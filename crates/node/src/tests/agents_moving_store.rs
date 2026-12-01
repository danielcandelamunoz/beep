use super::*;
use tempfile::TempDir;

fn stored(bytes: &[u8]) -> Stored {
    Stored {
        bytes: bytes.to_vec(),
        path: PathBuf::from("s.jsonl"),
    }
}

#[test]
fn every_replacement_is_kept_under_a_name_of_its_own() {
    let dir = TempDir::new().expect("a temp folder");
    let path = dir.path().join("s.jsonl");
    fs::write(&path, b"first\n").expect("a transcript");
    write(&path, &stored(b"second\n")).expect("the first replacement");
    write(&path, &stored(b"third\n")).expect("the second replacement");
    assert_eq!(fs::read(&path).unwrap(), b"third\n");
    let mut aside: Vec<Vec<u8>> = fs::read_dir(dir.path())
        .unwrap()
        .flatten()
        .filter(|f| f.file_name().to_string_lossy().contains(".replaced-"))
        .map(|f| fs::read(f.path()).unwrap())
        .collect();
    aside.sort();
    assert_eq!(aside, [b"first\n".to_vec(), b"second\n".to_vec()]);
}

#[test]
fn a_transcript_the_new_one_extends_is_replaced_without_a_copy() {
    let dir = TempDir::new().expect("a temp folder");
    let path = dir.path().join("s.jsonl");
    fs::write(&path, b"first\n").expect("a transcript");
    write(&path, &stored(b"first\nmore\n")).expect("an extension");
    assert_eq!(fs::read(&path).unwrap(), b"first\nmore\n");
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
}

mod agy_conversations {
    use super::*;
    use prost::Message;
    use rusqlite::{Connection, OpenFlags};

    #[derive(Clone, PartialEq, Message)]
    struct Blob {
        #[prost(message, optional, tag = "1")]
        space: Option<Space>,
        #[prost(string, tag = "7")]
        top: String,
        #[prost(bytes = "vec", tag = "9")]
        unknown: Vec<u8>,
        #[prost(string, tag = "12")]
        note: String,
    }

    #[derive(Clone, PartialEq, Message)]
    struct Space {
        #[prost(string, tag = "1")]
        uri: String,
        #[prost(string, tag = "2")]
        root: String,
        #[prost(string, tag = "3")]
        other: String,
        #[prost(fixed64, tag = "4")]
        stamp: u64,
    }

    const OLD: &str = "file:///srv/laptop/app";
    const NEW: &str = "file:///work/app";

    fn blob(folder: &str) -> Blob {
        Blob {
            space: Some(Space {
                uri: folder.to_owned(),
                root: folder.to_owned(),
                other: format!("{folder}/sub"),
                stamp: 99,
            }),
            top: folder.to_owned(),
            unknown: b"\x00keep\xff".to_vec(),
            note: format!("{folder}/not-a-folder-field"),
        }
    }

    fn folders() -> Folders {
        Folders {
            old: PathBuf::from("/srv/laptop/app"),
            new: PathBuf::from("/work/app"),
        }
    }

    fn conversation(path: &Path) {
        let conn = Connection::open(path).expect("a database");
        conn.execute_batch(
            "CREATE TABLE trajectory_metadata_blob (id TEXT DEFAULT 'main' PRIMARY KEY, data BLOB);
             CREATE TABLE executor_metadata (idx INTEGER PRIMARY KEY, data BLOB);
             CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB);",
        )
        .expect("the schema");
        conn.execute(
            "INSERT INTO trajectory_metadata_blob (data) VALUES (?1)",
            [blob(OLD).encode_to_vec()],
        )
        .expect("the blob");
        conn.execute(
            "INSERT INTO steps VALUES (0, 15, ?1), (1, 14, ?2)",
            rusqlite::params![blob(OLD).encode_to_vec(), blob_in_step(OLD).encode_to_vec()],
        )
        .expect("steps");
    }

    #[derive(Clone, PartialEq, Message)]
    struct Step {
        #[prost(message, optional, tag = "19")]
        user: Option<Wrapper>,
    }

    #[derive(Clone, PartialEq, Message)]
    struct Wrapper {
        #[prost(message, optional, tag = "12")]
        state: Option<Folder>,
    }

    #[derive(Clone, PartialEq, Message)]
    struct Folder {
        #[prost(string, tag = "12")]
        uri: String,
        #[prost(string, tag = "13")]
        text: String,
    }

    fn blob_in_step(folder: &str) -> Step {
        Step {
            user: Some(Wrapper {
                state: Some(Folder {
                    uri: folder.to_owned(),
                    text: format!("cd {folder}"),
                }),
            }),
        }
    }

    fn column(path: &Path, sql: &str) -> Vec<u8> {
        Connection::open(path)
            .expect("opened")
            .query_row(sql, [], |row| row.get(0))
            .expect("a row")
    }

    #[test]
    fn refiling_changes_the_folder_fields_and_keeps_every_other_byte() {
        let dir = TempDir::new().expect("a temp folder");
        let path = dir.path().join("c1.db");
        conversation(&path);

        agy::relocate(&path, &folders()).expect("refiled");

        let data = column(&path, "SELECT data FROM trajectory_metadata_blob");
        let moved = Blob::decode(data.as_slice()).expect("a blob");
        let space = moved.space.expect("a workspace");
        assert_eq!((space.uri.as_str(), space.root.as_str()), (NEW, NEW));
        assert_eq!(moved.top, NEW);
        // A field that only holds a path inside the folder, text, and the
        // fields no struct names stay.
        assert_eq!(space.other, format!("{OLD}/sub"));
        assert_eq!(moved.note, blob(OLD).note);
        assert_eq!(moved.unknown, blob(OLD).unknown);
        assert_eq!(space.stamp, 99);
        let mut expected = blob(OLD);
        expected.top = NEW.to_owned();
        let space = expected.space.as_mut().expect("a workspace");
        space.uri = NEW.to_owned();
        space.root = NEW.to_owned();
        assert_eq!(data, expected.encode_to_vec());

        let step = column(&path, "SELECT step_payload FROM steps WHERE idx = 1");
        let step = Step::decode(step.as_slice()).expect("a step");
        let folder = step.user.and_then(|user| user.state).expect("a folder");
        assert_eq!(folder.uri, NEW);
        assert_eq!(folder.text, format!("cd {OLD}"));
        let other = column(&path, "SELECT step_payload FROM steps WHERE idx = 0");
        assert_eq!(other, blob(OLD).encode_to_vec());
    }

    #[test]
    fn a_conversation_whose_folder_cannot_be_found_is_refused_and_left_as_it_is() {
        let dir = TempDir::new().expect("a temp folder");
        let path = dir.path().join("c1.db");
        conversation(&path);
        let before = column(&path, "SELECT data FROM trajectory_metadata_blob");
        let elsewhere = Folders {
            old: PathBuf::from("/srv/other"),
            new: PathBuf::from("/work/app"),
        };

        let error = agy::relocate(&path, &elsewhere).expect_err("refused");
        assert!(error.to_string().contains("update Beep"), "{error}");
        assert_eq!(
            column(&path, "SELECT data FROM trajectory_metadata_blob"),
            before
        );

        // A layout with no workspace fields where they were.
        let strange = Blob {
            space: None,
            top: String::new(),
            unknown: b"x".to_vec(),
            note: OLD.to_owned(),
        };
        Connection::open(&path)
            .expect("opened")
            .execute(
                "UPDATE trajectory_metadata_blob SET data = ?1",
                [strange.encode_to_vec()],
            )
            .expect("a new layout");
        assert!(agy::relocate(&path, &folders()).is_err());
    }

    #[test]
    fn the_same_folder_needs_no_change() {
        let dir = TempDir::new().expect("a temp folder");
        let path = dir.path().join("c1.db");
        conversation(&path);
        let same = Folders {
            old: PathBuf::from("/work/app"),
            new: PathBuf::from("/work/app"),
        };

        agy::relocate(&path, &same).expect("nothing to do");
    }

    #[test]
    fn a_snapshot_holds_what_a_running_writer_committed_and_has_no_log() {
        let dir = TempDir::new().expect("a temp folder");
        let path = dir.path().join("c1.db");
        let writer = Connection::open(&path).expect("a database");
        writer
            .execute_batch(
                "PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;
                 CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_payload BLOB);
                 INSERT INTO steps VALUES (0, x'01');",
            )
            .expect("the schema");
        writer
            .execute("INSERT INTO steps VALUES (1, x'02')", [])
            .expect("a committed row");
        writer
            .execute_batch("BEGIN; INSERT INTO steps VALUES (2, x'03');")
            .expect("an open one");
        assert!(
            fs::metadata(dir.path().join("c1.db-wal"))
                .expect("a log")
                .len()
                > 0
        );
        let into = dir.path().join("out/snapshot.db");

        agy::snapshot(&path, &into).expect("a snapshot");

        let copy =
            Connection::open_with_flags(&into, OpenFlags::SQLITE_OPEN_READ_ONLY).expect("opened");
        let rows: Vec<i64> = copy
            .prepare("SELECT idx FROM steps ORDER BY idx")
            .expect("a query")
            .query_map([], |row| row.get(0))
            .expect("rows")
            .flatten()
            .collect();
        assert_eq!(rows, [0, 1]);
        assert!(!dir.path().join("out/snapshot.db-wal").exists());
        // Replaced, not refused, the next time.
        agy::snapshot(&path, &into).expect("a second snapshot");
    }

    fn moved(uri: &str, old: &str, new: &str) -> Option<String> {
        agy::remap_uri(
            uri,
            &Folders {
                old: PathBuf::from(old),
                new: PathBuf::from(new),
            },
        )
    }

    #[test]
    fn folder_uris_follow_the_machines_path_style() {
        // Windows to Linux, with the drive letter in either case.
        for uri in ["file:///c%3A/Users/me/app", "file:///C%3A/Users/me/app"] {
            assert_eq!(
                moved(uri, "C:\\Users\\me\\app", "/work/app").as_deref(),
                Some("file:///work/app")
            );
        }
        assert_eq!(
            moved(
                "file:///c%3A/Users/me/app/my%20dir",
                "c:\\Users\\me\\app",
                "/work/app"
            )
            .as_deref(),
            Some("file:///work/app/my%20dir")
        );
        // Linux to Windows.
        assert_eq!(
            moved("file:///srv/app", "/srv/app", "C:\\Users\\me\\my app").as_deref(),
            Some("file:///c%3A/Users/me/my%20app")
        );
        // Windows to Windows.
        assert_eq!(
            moved(
                "file:///C%3A/Users/me/app",
                "c:\\Users\\me\\app",
                "D:\\work\\app"
            )
            .as_deref(),
            Some("file:///d%3A/work/app")
        );
        // Another folder, and one that only shares a name prefix.
        assert_eq!(
            moved("file:///c%3A/Users/you/app", "C:\\Users\\me\\app", "/w"),
            None
        );
        assert_eq!(moved("file:///srv/app2", "/srv/app", "/w"), None);
    }

    #[test]
    fn a_conversation_set_aside_keeps_its_log_and_comes_back_when_the_new_one_fails() {
        let dir = TempDir::new().expect("a temp folder");
        let db = dir.path().join("conversations/c1.db");
        fs::create_dir_all(db.parent().unwrap()).expect("folders");
        fs::write(&db, b"old").expect("an old conversation");
        fs::write(dir.path().join("conversations/c1.db-wal"), b"old log").expect("a log");
        let copy = dir.path().join("copy.db");
        conversation(&copy);

        agy::arrive(&copy, &db, &folders()).expect("arrived");

        let aside: Vec<_> = fs::read_dir(db.parent().unwrap())
            .unwrap()
            .flatten()
            .map(|f| f.file_name().to_string_lossy().into_owned())
            .filter(|name| name.contains(".replaced-"))
            .collect();
        assert_eq!(aside.len(), 2, "{aside:?}");
        assert!(aside.iter().any(|name| name.ends_with("-wal")));
        assert!(!dir.path().join("conversations/c1.db-wal").exists());
        assert!(!dir.path().join("conversations/c1.db.partial").exists());
        let data = column(&db, "SELECT data FROM trajectory_metadata_blob");
        assert_eq!(
            Blob::decode(data.as_slice()).unwrap().top,
            NEW,
            "refiled before it was placed"
        );

        // A copy that cannot be refiled leaves what is there alone.
        fs::write(&copy, b"not a database").expect("a broken copy");
        let before = fs::read(&db).expect("the conversation");
        fs::write(dir.path().join("conversations/c1.db-wal"), b"live log").expect("a log");
        assert!(agy::arrive(&copy, &db, &folders()).is_err());
        assert_eq!(fs::read(&db).unwrap(), before);
        assert_eq!(
            fs::read(dir.path().join("conversations/c1.db-wal")).unwrap(),
            b"live log"
        );
        assert!(!dir.path().join("conversations/c1.db.partial").exists());
    }
}
