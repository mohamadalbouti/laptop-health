// Network packages that Cargo.lock lists but the shipped Windows build never
// contains (ADR 0014 §E). Cargo.lock records the packages of every target:
// `tauri` depends on `reqwest` (and through it `hyper`, `hyper-util`,
// `socket2`) only for Android and iOS. check:no-network accepts exactly
// these names in the lock; check:no-network-tree (CI, after the Rust
// toolchain) proves with `cargo tree --target x86_64-pc-windows-msvc` that
// none of them, nor any other forbidden package, is in the built tree.
// Adding a name here needs that proof and an ADR line.

export const UNREACHABLE: ReadonlySet<string> = new Set(['reqwest', 'hyper', 'hyper-util', 'socket2']);

/** The targets this version ships. */
export const SHIPPED_TARGETS: readonly string[] = ['x86_64-pc-windows-msvc'];
