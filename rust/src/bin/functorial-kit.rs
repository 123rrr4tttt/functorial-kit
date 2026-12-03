use std::path::PathBuf;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.len() < 2 || args[0] != "init" {
        eprintln!("usage: functorial-kit init <dir> [--name <crate>] [--kit <dependency-body>]");
        std::process::exit(2);
    }
    let dir = PathBuf::from(&args[1]);
    let flag = |name: &str, default: &str| {
        args.iter()
            .position(|a| a == name)
            .and_then(|i| args.get(i + 1))
            .cloned()
            .unwrap_or_else(|| default.to_string())
    };
    let crate_name = flag("--name", "functorial-project");
    let kit_dep = flag("--kit", "version = \"0.1\"");
    match functorial_kit::init::write_scaffold(&dir, &crate_name, &kit_dep) {
        Ok(written) => println!(
            "{}",
            serde_json::to_string_pretty(
                &serde_json::json!({ "command": "init", "dir": dir, "written": written })
            )
            .unwrap_or_default()
        ),
        Err(e) => {
            eprintln!("functorial-kit init: {e}");
            std::process::exit(1);
        }
    }
}
