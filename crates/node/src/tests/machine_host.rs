use super::*;

#[test]
fn host_names_are_cut_whole_and_the_first_label_is_the_name() {
    let long = "h".repeat(MAX_MACHINE_NAME + 10);
    assert_eq!(short_name(&long), "h".repeat(MAX_MACHINE_NAME));
    let wide = "\u{e9}".repeat(MAX_MACHINE_NAME);
    assert_eq!(short_name(&wide), "\u{e9}".repeat(MAX_MACHINE_NAME / 2));
    assert_eq!(short_name("build-box.example.net"), "build-box");
    assert_eq!(short_name(""), NO_HOSTNAME);
    assert_eq!(short_name(".example"), NO_HOSTNAME);
}

#[test]
fn a_wsl_machine_is_named_after_its_distribution_and_host() {
    assert_eq!(
        cut(&in_wsl("Ubuntu-24.04", "desk-pc.example.net")),
        "Ubuntu-24.04 on desk-pc"
    );
    assert_eq!(cut(&in_wsl("Ubuntu", "")), "Ubuntu");
}
