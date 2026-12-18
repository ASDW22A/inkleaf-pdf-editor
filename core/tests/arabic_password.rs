// SPDX-License-Identifier: GPL-3.0-or-later
//! Arabic passwords, in both directions.
//!
//! PDF 2.0 encryption (revision 6) puts the password through SASLprep, which
//! carries RFC 3454's bidirectional rule: a string that mixes Arabic and Latin
//! letters, or that does not both start and end with an Arabic letter, is
//! refused. An ordinary password like "كلمة-السر-٢٠٢٦" was refused that way, so
//! protecting a PDF with it failed with a decryption error, and a file protected
//! elsewhere with it could not be opened. Every reader a protected copy has to
//! open in (qpdf, poppler, pdf.js) hashes the bytes it was handed, with no
//! stringprep at all, so the core now does the same when SASLprep refuses a
//! password (see core/vendor/README.md). These tests hold that in place.

use inkleaf_core::{decrypt, inspect, protect, ProtectRequest};

/// A one-page PDF with one line of text, so the round trip runs with no
/// fixture on disk. Made by hand: five objects, a classic xref table.
const MINIMAL: &[u8] = b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n4 0 obj\n<< /Length 52 >>\nstream\nBT /F1 14 Tf 30 150 Td (InkLeaf password test) Tj ET\nendstream\nendobj\n5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\nxref\n0 6\n0000000000 65535 f \n0000000015 00000 n \n0000000064 00000 n \n0000000121 00000 n \n0000000247 00000 n \n0000000349 00000 n \ntrailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n419\n%%EOF\n";

/// The passwords from the bug report: pure Arabic, Arabic with Arabic-Indic
/// digits, Arabic mixed with Latin, and Latin.
const PASSWORDS: [&str; 4] = ["كلمةالسر", "كلمة-السر-٢٠٢٦", "كلمة-pass-2026", "hotel-2026"];

fn request(user_password: &str) -> ProtectRequest {
    ProtectRequest {
        user_password: user_password.into(),
        owner_password: String::new(),
        allow_print: true,
        allow_copy: false,
        allow_edit: false,
    }
}

fn fixture(name: &str) -> Option<Vec<u8>> {
    let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures").join(name);
    std::fs::read(path).ok()
}

/// Every stream decompressed, searched as text: the page's own content stream
/// after a save is deflated.
fn contains_text(pdf: &[u8], needle: &str) -> bool {
    let doc = lopdf::Document::load_mem(pdf).expect("the copy should load");
    doc.objects.values().any(|obj| match obj {
        lopdf::Object::Stream(s) => {
            let data = s.decompressed_content().unwrap_or_else(|_| s.content.clone());
            String::from_utf8_lossy(&data).contains(needle)
        }
        lopdf::Object::String(bytes, _) => String::from_utf8_lossy(bytes).contains(needle),
        _ => false,
    })
}

#[test]
fn arabic_passwords_protect_and_open_again() {
    for password in PASSWORDS {
        let out = protect(MINIMAL, &request(password), &[7u8; 32])
            .unwrap_or_else(|e| panic!("protecting with {password:?} failed: {e}"));

        let info = inspect(&out).unwrap();
        assert!(info.encrypted, "{password:?}: the copy should be encrypted");
        assert!(!info.opens_without_password, "{password:?}: the copy should want its password");

        assert!(decrypt(&out, "not-the-password").is_err(), "{password:?}: a wrong password should be refused");

        let plain = decrypt(&out, password).unwrap_or_else(|e| panic!("opening with {password:?} failed: {e}"));
        assert_eq!(inspect(&plain).unwrap().page_count, 1, "{password:?}: the page should come back");
        assert!(contains_text(&plain, "InkLeaf password test"), "{password:?}: the page's text should come back");
    }
}

#[test]
fn opens_a_file_qpdf_protected_with_an_arabic_password() {
    // qpdf 10.6.3 wrote this one, AES-256 (revision 6), user password
    // "كلمة-السر-٢٠٢٦" - see tests/fixtures/SOURCES.md
    let Some(pdf) = fixture("arabic-password-qpdf.pdf") else {
        panic!("tests/fixtures/arabic-password-qpdf.pdf is missing");
    };
    assert!(inspect(&pdf).unwrap().encrypted);
    assert!(decrypt(&pdf, "not-the-password").is_err());
    let plain = decrypt(&pdf, "كلمة-السر-٢٠٢٦").expect("qpdf's file should open with its own password");
    assert!(contains_text(&plain, "Invoice number"));
}
