//! APIs: GetCurrentProcess, OpenProcessToken(TOKEN_QUERY),
//! GetTokenInformation(TokenElevation, TokenElevationType,
//! TokenLinkedToken, TokenUser, TokenIntegrityLevel), GetSidSubAuthority,
//! GetSidSubAuthorityCount, ConvertSidToStringSidW, LocalFree, CloseHandle.
//!
//! Read-only: tokens are opened with TOKEN_QUERY and never adjusted.

use windows::Win32::Foundation::{CloseHandle, HANDLE, HLOCAL, LocalFree};
use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
use windows::Win32::Security::{
    GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TOKEN_ELEVATION,
    TOKEN_ELEVATION_TYPE, TOKEN_INFORMATION_CLASS, TOKEN_LINKED_TOKEN, TOKEN_MANDATORY_LABEL,
    TOKEN_QUERY, TOKEN_USER, TokenElevation, TokenElevationType, TokenElevationTypeFull,
    TokenIntegrityLevel, TokenLinkedToken, TokenUser,
};
use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
use windows::core::PWSTR;

/// An owned token handle, closed on drop.
pub struct Token(HANDLE);

impl Drop for Token {
    fn drop(&mut self) {
        // SAFETY: the handle came from OpenProcessToken or TokenLinkedToken
        // and is closed exactly once.
        unsafe {
            let _ = CloseHandle(self.0);
        }
    }
}

impl Token {
    pub(super) fn raw(&self) -> HANDLE {
        self.0
    }
}

/// This process's token, TOKEN_QUERY only.
pub fn own() -> Option<Token> {
    let mut h = HANDLE::default();
    // SAFETY: own process pseudo-handle and a valid out pointer.
    unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut h) }.ok()?;
    Some(Token(h))
}

/// Fixed-size token information into `T`.
fn info<T: Default>(t: &Token, class: TOKEN_INFORMATION_CLASS) -> Option<T> {
    let mut out = T::default();
    let mut ret = 0u32;
    // SAFETY: the buffer is a `T` of the size passed; `class` is one whose
    // answer is exactly a `T` (callers below).
    unsafe {
        GetTokenInformation(
            t.0,
            class,
            Some((&mut out as *mut T).cast()),
            size_of::<T>() as u32,
            &mut ret,
        )
    }
    .ok()?;
    Some(out)
}

/// True if this process runs elevated (schema `collector.elevated`).
pub fn is_elevated() -> bool {
    own()
        .and_then(|t| info::<TOKEN_ELEVATION>(&t, TokenElevation))
        .is_some_and(|e| e.TokenIsElevated != 0)
}

/// SECURITY_MANDATORY_HIGH_RID: administrators, elevated or with UAC off.
const HIGH_INTEGRITY_RID: u32 = 0x3000;

/// For the app's start check (ADR 0018 §1): elevated, OR at high integrity
/// or above (so it does not rest on TokenIsElevated alone when UAC is off,
/// or for SYSTEM). `None` when either cannot be read; the caller then
/// refuses.
pub fn elevation() -> Option<bool> {
    let t = own()?;
    let elevated = info::<TOKEN_ELEVATION>(&t, TokenElevation)?.TokenIsElevated != 0;
    Some(elevated || integrity_rid(&t)? >= HIGH_INTEGRITY_RID)
}

/// The token's integrity level RID (0x2000 medium, 0x3000 high, ...).
fn integrity_rid(t: &Token) -> Option<u32> {
    let mut len = 0u32;
    // SAFETY: size query with no buffer; fails with the needed size.
    let _ = unsafe { GetTokenInformation(t.0, TokenIntegrityLevel, None, 0, &mut len) };
    if len == 0 || len > 4096 {
        return None;
    }
    // u64 storage keeps TOKEN_MANDATORY_LABEL (pointer-aligned) aligned.
    let mut buf = vec![0u64; (len as usize).div_ceil(8)];
    // SAFETY: `buf` holds at least `len` bytes.
    unsafe { GetTokenInformation(t.0, TokenIntegrityLevel, Some(buf.as_mut_ptr().cast()), len, &mut len) }
        .ok()?;
    // SAFETY: on success the buffer starts with a TOKEN_MANDATORY_LABEL
    // whose SID points inside the same buffer, alive for this scope. The
    // count is read first and the last sub-authority index is in range.
    unsafe {
        let sid = (*buf.as_ptr().cast::<TOKEN_MANDATORY_LABEL>()).Label.Sid;
        if sid.is_invalid() {
            return None;
        }
        let count = *GetSidSubAuthorityCount(sid);
        if count == 0 {
            return None;
        }
        Some(*GetSidSubAuthority(sid, u32::from(count) - 1))
    }
}

/// The non-elevated half of a split (UAC) token, when this process holds
/// the elevated half. `None` otherwise: a standard token's linked token is
/// the ELEVATED one, which must never stand for "the standard user". The
/// linked token comes at identification level, enough for Authz and for
/// nothing else (ADR 0013 §6).
pub fn linked_standard_token() -> Option<Token> {
    let own = own()?;
    let kind = info::<TOKEN_ELEVATION_TYPE>(&own, TokenElevationType)?;
    if kind != TokenElevationTypeFull {
        return None;
    }
    let linked = info::<TOKEN_LINKED_TOKEN>(&own, TokenLinkedToken)?;
    (!linked.LinkedToken.is_invalid()).then(|| Token(linked.LinkedToken))
}

/// The user SID of this process's token as a string (`S-1-5-21-...`).
pub fn user_sid() -> Option<String> {
    let t = own()?;
    let mut len = 0u32;
    // SAFETY: size query with no buffer; fails with the needed size.
    let _ = unsafe { GetTokenInformation(t.0, TokenUser, None, 0, &mut len) };
    if len == 0 || len > 4096 {
        return None;
    }
    // u64 storage keeps TOKEN_USER (pointer-aligned) aligned.
    let mut buf = vec![0u64; (len as usize).div_ceil(8)];
    // SAFETY: `buf` holds at least `len` bytes.
    unsafe { GetTokenInformation(t.0, TokenUser, Some(buf.as_mut_ptr().cast()), len, &mut len) }
        .ok()?;
    // SAFETY: on success the buffer starts with a TOKEN_USER whose SID
    // pointer points inside the same buffer, alive for this scope.
    let sid = unsafe { (*buf.as_ptr().cast::<TOKEN_USER>()).User.Sid };
    let mut s = PWSTR::null();
    // SAFETY: a valid SID; `s` is allocated by the API and freed below
    // with LocalFree, once.
    unsafe {
        ConvertSidToStringSidW(sid, &mut s).ok()?;
        let out = s.to_string().ok();
        let _ = LocalFree(Some(HLOCAL(s.0.cast())));
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn own_user_sid_has_the_string_form() {
        let sid = user_sid().expect("user sid");
        assert!(sid.starts_with("S-1-5-"), "{sid}");
        assert!(
            sid.bytes()
                .all(|b| b.is_ascii_digit() || b == b'-' || b == b'S')
        );
    }

    #[test]
    fn the_start_check_agrees_with_this_process() {
        let t = own().expect("token");
        let rid = integrity_rid(&t).expect("integrity level");
        assert!((0x1000..=0x4000).contains(&rid), "{rid:#x}");
        // Medium (a standard test run) is not elevated; high or an
        // elevated token is.
        assert_eq!(elevation(), Some(is_elevated() || rid >= HIGH_INTEGRITY_RID));
    }

    #[test]
    fn a_standard_process_has_no_linked_standard_token() {
        if is_elevated() {
            return;
        }
        // The linked token of a standard token is the elevated one; it must
        // never be returned as "the standard user".
        assert!(linked_standard_token().is_none());
    }
}
