# Vendored crates

`core/Cargo.toml` takes these from this directory instead of crates.io. A
vendored crate is a crate we have changed, so the change lives here, in the
repository, where it can be read, reviewed and re-applied.

## lopdf 0.47.0

The PDF library the core is built on. The source is the crate as published on
crates.io (`lopdf-0.47.0.crate`), MIT, by Junfeng Liu and contributors: `src/`,
`Cargo.toml`, `LICENSE`, `README.md`, `CHANGELOG.md`, `rustfmt.toml`. The
crate's own `tests/` and `examples/` are not vendored, so their `[[test]]` and
`[[example]]` targets are removed from the manifest; nothing else in the
manifest is touched. The version here must match the one the core asks for: it
is the version in `core/Cargo.lock`, 0.47.0.

### The one change

`sanitize_password_r6` in `src/encryption/algorithms.rs`. PDF 2.0 encryption
(revision 6) says to run the password through SASLprep (RFC 4013) first, and
SASLprep carries RFC 3454's bidirectional rule: a string that mixes
right-to-left and left-to-right letters, or that does not both start and end
with an RTL letter, is refused. Ordinary Arabic passwords are refused by it:

| password | SASLprep | before |
| --- | --- | --- |
| `كلمةالسر` | accepted | worked |
| `كلمة السر`, `كلمة-السر` | accepted | worked |
| `كلمة-السر-٢٠٢٦` | refused: the last character is an Arabic-Indic digit, and the rule wants the last character to be an Arabic letter too | failed |
| `كلمة-السر-2026` | refused: Latin letters next to Arabic ones | failed |
| `كلمة-pass-2026` | refused: Latin letters next to Arabic ones | failed |

lopdf ran that sanitizer inside `EncryptionVersion::try_from` (writing) and in
the loader (opening). The refusal becomes `lopdf::Error::Decryption`, which
displays as "decryption error", so the app showed that and nothing else.

The readers a protected copy has to open in - qpdf, poppler and pdf.js - run no
stringprep at all: they hash the bytes of the password they were handed. So
when SASLprep refuses a password, the patched function hashes the password's own
UTF-8 bytes instead of failing. When SASLprep accepts it, its output is used
exactly as before, which keeps every password that worked working.

The fix is here, in the password step both directions share, and not in the
core's `protect`: computing `/U` and `/UE` in `protect` and writing over what
lopdf produced fixes writing only. The loader sanitizes the password too, so a
copy written that way still could not be opened by the app itself.

Known limit, unchanged by this patch: a password SASLprep *accepts* but
normalizes to different bytes (NFKC: `ﬁ` becomes `fi`, for example) is still
hashed in its normalized form, so a copy written here would not open in qpdf
with the raw spelling. Such passwords are rare; the alternative, hashing raw
bytes always, would change the bytes of every non-ASCII password that already
works.

### Re-applying on a lopdf bump

1. Take the new version's source from crates.io
   (`curl -LO https://static.crates.io/crates/lopdf/lopdf-<version>.crate`,
   `tar xzf lopdf-<version>.crate`) and replace `src/`, `Cargo.toml`, `LICENSE`,
   `README.md`, `CHANGELOG.md` and `rustfmt.toml` here with it. Delete `tests/`
   and `examples/` and remove their `[[test]]` / `[[example]]` blocks from
   `Cargo.toml`.
2. Apply `../lopdf-saslprep.patch` from this directory:
   `git apply ../lopdf-saslprep.patch`. If it does not apply cleanly, the
   function moved or changed: open `src/encryption/algorithms.rs`, find
   `sanitize_password_r6`, and make it hash the password's own UTF-8 bytes when
   `stringprep::saslprep` returns an error, as the patch does.
3. Point `core/Cargo.toml` at the new version in the `lopdf = { path = ... }`
   line's comment-free form (the version is in the vendored `Cargo.toml`), then
   `cd core && cargo build --locked` and let it update `core/Cargo.lock`.
4. Rebuild the wasm with `npm run build:core` and commit it, then
   `cargo test`, `cargo clippy --all-targets -- -D warnings` and
   `xvfb-run -a npm run test:protect-arabic`. The last one is the point of the
   patch: an Arabic password that mixes scripts must still protect a copy that
   qpdf opens.
