use super::{super::types::dir_arg, *};

fn from(dir: &str) -> Installed {
    Installed::From(PathBuf::from(dir))
}

#[test]
fn no_service_lets_a_join_install_one() {
    let action = decide(&Installed::No, Path::new("/srv/new")).unwrap();
    assert_eq!(action, Action::Install);
}

#[test]
fn a_service_from_this_folder_is_started_not_rewritten() {
    let action = decide(&from("/srv/node"), Path::new("/srv/node")).unwrap();
    assert_eq!(action, Action::Start);
}

#[test]
fn a_service_from_another_folder_is_left_alone() {
    assert!(decide(&from("/srv/node"), Path::new("/srv/other")).is_err());
}

#[test]
fn a_service_whose_folder_is_unknown_is_left_alone() {
    assert!(decide(&Installed::Unreadable, Path::new("/srv/other")).is_err());
}

#[test]
fn dir_arg_reads_the_folder_after_the_flag() {
    let args: Vec<String> = ["/bin/beep-node", "--dir", "/a b", "run"]
        .map(String::from)
        .to_vec();
    assert_eq!(dir_arg(&args), Some(PathBuf::from("/a b")));
    assert_eq!(dir_arg(&args[..2]), None);
}
