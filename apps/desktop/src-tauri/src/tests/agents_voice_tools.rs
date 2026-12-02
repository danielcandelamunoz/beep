use super::*;

#[test]
fn voice_tool_text_helpers_clean_and_cap() {
    assert_eq!(
        strip_html("Merged <code>foo</code> &amp; <b>bar</b>"),
        "Merged foo & bar"
    );
    assert_eq!(
        group_path("/Users/user/Projects/work/app/"),
        Some("work/app".to_owned())
    );
    assert_eq!(
        group_path("/home/user/work/app"),
        Some("work/app".to_owned())
    );
    assert_eq!(cap_chars("abcdef", 4), "abcd...");
    assert_eq!(cap_chars("abcd", 4), "abcd");
}
