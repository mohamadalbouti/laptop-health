//! APIs: CoCreateInstance(WbemLocator), IWbemLocator::ConnectServer,
//! CoSetProxyBlanket, IWbemServices::ExecQuery (semi-synchronous),
//! IEnumWbemClassObject::Next (with timeout), IWbemClassObject::Get,
//! VariantClear.
//!
//! A thin read-only WMI layer with a deadline per query (ADR 0011 §3). The
//! `wmi` crate's synchronous API waits with WBEM_INFINITE; here every
//! `Next` call waits at most one second and the query stops at the
//! deadline. Releasing the enumerator cancels the semi-synchronous call.
//!
//! Queries name their columns explicitly: no `SELECT *`, so a serial
//! number column is never read, even by accident.

use super::OsError;
use crate::stage::Deadline;
use std::collections::BTreeMap;
use windows::Win32::System::Com::{
    CLSCTX_INPROC_SERVER, CoCreateInstance, CoSetProxyBlanket, EOAC_NONE, RPC_C_AUTHN_LEVEL_CALL,
    RPC_C_IMP_LEVEL_IMPERSONATE,
};
use windows::Win32::System::Rpc::{RPC_C_AUTHN_WINNT, RPC_C_AUTHZ_NONE};
use windows::Win32::System::Variant::{
    VARIANT, VT_BOOL, VT_BSTR, VT_EMPTY, VT_I1, VT_I2, VT_I4, VT_I8, VT_INT, VT_NULL, VT_R4, VT_R8,
    VT_UI1, VT_UI2, VT_UI4, VT_UI8, VT_UINT, VariantClear,
};
use windows::Win32::System::Wmi::{
    IEnumWbemClassObject, IWbemClassObject, IWbemContext, IWbemLocator, IWbemServices,
    WBEM_FLAG_FORWARD_ONLY, WBEM_FLAG_RETURN_IMMEDIATELY, WBEM_GENERIC_FLAG_TYPE, WBEM_S_TIMEDOUT,
    WbemLocator,
};
use windows::core::{BSTR, HSTRING};

/// A WMI property value, reduced to what the contract needs.
#[derive(Clone, Debug, PartialEq)]
pub enum Val {
    Null,
    Bool(bool),
    Int(i64),
    UInt(u64),
    Float(f64),
    Str(String),
}

impl Val {
    pub fn str(&self) -> Option<String> {
        match self {
            Val::Str(s) => Some(s.clone()),
            _ => None,
        }
    }

    /// Integers, including CIM uint64/sint64, which WMI returns as strings.
    pub fn i64(&self) -> Option<i64> {
        match self {
            Val::Int(v) => Some(*v),
            Val::UInt(v) => i64::try_from(*v).ok(),
            Val::Str(s) => s.trim().parse().ok(),
            _ => None,
        }
    }

    pub fn f64(&self) -> Option<f64> {
        match self {
            Val::Int(v) => Some(*v as f64),
            Val::UInt(v) => Some(*v as f64),
            Val::Float(v) if v.is_finite() => Some(*v),
            Val::Str(s) => s.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
            _ => None,
        }
    }

    pub fn bool(&self) -> Option<bool> {
        match self {
            Val::Bool(b) => Some(*b),
            _ => None,
        }
    }
}

/// One result object: property name -> value. Absent properties are Null.
#[derive(Clone, Debug, Default)]
pub struct Row(BTreeMap<String, Val>);

impl From<BTreeMap<String, Val>> for Row {
    /// For tests of the code that reads rows.
    fn from(m: BTreeMap<String, Val>) -> Self {
        Self(m)
    }
}

impl Row {
    pub fn get(&self, name: &str) -> &Val {
        self.0.get(name).unwrap_or(&Val::Null)
    }
}

pub struct Wmi {
    svc: IWbemServices,
}

impl Wmi {
    /// Connect to a local namespace, e.g. `ROOT\CIMV2`. COM must be
    /// initialized on this thread.
    pub fn connect(namespace: &str) -> Result<Self, OsError> {
        // SAFETY: COM is initialized by the caller (ffi::com::init). All
        // arguments are owned BSTRs that outlive the calls.
        unsafe {
            let locator: IWbemLocator = CoCreateInstance(&WbemLocator, None, CLSCTX_INPROC_SERVER)?;
            let empty = BSTR::new();
            let svc = locator.ConnectServer(
                &BSTR::from(namespace),
                &empty,
                &empty,
                &empty,
                0,
                &empty,
                None::<&IWbemContext>,
            )?;
            CoSetProxyBlanket(
                &svc,
                RPC_C_AUTHN_WINNT,
                RPC_C_AUTHZ_NONE,
                None,
                RPC_C_AUTHN_LEVEL_CALL,
                RPC_C_IMP_LEVEL_IMPERSONATE,
                None,
                EOAC_NONE,
            )?;
            Ok(Self { svc })
        }
    }

    /// Run a WQL query and read the named properties of every result,
    /// giving up at `deadline` with `OsError::Timeout`.
    pub fn query(
        &self,
        wql: &str,
        props: &[&str],
        deadline: &Deadline,
    ) -> Result<Vec<Row>, OsError> {
        let flags =
            WBEM_GENERIC_FLAG_TYPE(WBEM_FLAG_FORWARD_ONLY.0 | WBEM_FLAG_RETURN_IMMEDIATELY.0);
        // SAFETY: owned BSTR arguments; the returned enumerator is a COM
        // smart pointer released on drop (which cancels the call).
        let enumerator: IEnumWbemClassObject = unsafe {
            self.svc.ExecQuery(
                &BSTR::from("WQL"),
                &BSTR::from(wql),
                flags,
                None::<&IWbemContext>,
            )
        }?;
        let names: Vec<HSTRING> = props.iter().map(|p| HSTRING::from(*p)).collect();
        let mut rows = Vec::new();
        loop {
            if deadline.expired() {
                return Err(OsError::Timeout);
            }
            let wait = deadline.remaining_ms().min(1000) as i32;
            let mut objs: [Option<IWbemClassObject>; 1] = [None];
            let mut returned = 0u32;
            // SAFETY: `objs` has room for exactly one object, matching the
            // slice length passed; `returned` is a valid out pointer.
            let hr = unsafe { enumerator.Next(wait, &mut objs, &mut returned) };
            if hr.0 == WBEM_S_TIMEDOUT.0 {
                continue;
            }
            if hr.is_err() {
                return Err(OsError::from_hresult(hr.0));
            }
            let Some(obj) = objs[0].take().filter(|_| returned == 1) else {
                break; // WBEM_S_FALSE: no more objects
            };
            let mut row = BTreeMap::new();
            for (name, h) in props.iter().zip(&names) {
                row.insert((*name).to_owned(), read_property(&obj, h));
            }
            rows.push(Row(row));
        }
        Ok(rows)
    }
}

fn read_property(obj: &IWbemClassObject, name: &HSTRING) -> Val {
    let mut v = VARIANT::default();
    // SAFETY: `v` is a zeroed VARIANT owned here; Get fills it and
    // VariantClear releases whatever it allocated (BSTR, arrays).
    unsafe {
        if obj.Get(name, 0, &mut v, None, None).is_err() {
            return Val::Null;
        }
        let out = variant_to_val(&v);
        let _ = VariantClear(&mut v);
        out
    }
}

/// SAFETY: `v` must be a VARIANT initialized by the OS (vt matches the
/// active union member).
unsafe fn variant_to_val(v: &VARIANT) -> Val {
    // SAFETY: reading the discriminant and the union member it names.
    unsafe {
        let inner = &v.Anonymous.Anonymous;
        let u = &inner.Anonymous;
        match inner.vt {
            VT_EMPTY | VT_NULL => Val::Null,
            VT_BOOL => Val::Bool(u.boolVal.0 != 0),
            VT_I1 => Val::Int(i64::from(u.cVal)),
            VT_UI1 => Val::Int(i64::from(u.bVal)),
            VT_I2 => Val::Int(i64::from(u.iVal)),
            VT_UI2 => Val::Int(i64::from(u.uiVal)),
            VT_I4 | VT_INT => Val::Int(i64::from(u.lVal)),
            VT_UI4 | VT_UINT => Val::Int(i64::from(u.ulVal)),
            VT_I8 => Val::Int(u.llVal),
            VT_UI8 => Val::UInt(u.ullVal),
            VT_R4 => Val::Float(f64::from(u.fltVal)),
            VT_R8 => Val::Float(u.dblVal),
            VT_BSTR => Val::Str((*u.bstrVal).to_string()),
            _ => Val::Null, // arrays and objects: not used by the contract
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Val;

    #[test]
    fn cim_uint64_arrives_as_a_string() {
        assert_eq!(Val::Str("17179869184".into()).i64(), Some(17_179_869_184));
        assert_eq!(Val::Str("17179869184".into()).f64(), Some(17_179_869_184.0));
        assert_eq!(Val::Str("n/a".into()).i64(), None);
        assert_eq!(Val::Null.i64(), None);
        assert_eq!(Val::UInt(u64::MAX).i64(), None);
        assert_eq!(Val::Float(f64::NAN).f64(), None);
        assert_eq!(Val::Int(1).bool(), None);
    }
}
