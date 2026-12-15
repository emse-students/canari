### Fixed - the in-app log's last lines before leaving the app are no longer lost on iPhone

The leave-screen write was cut by the iOS suspension before it committed, so lines up to a home press sat in memory until the app was killed. It now runs under an iOS background task, ended when the write settles. Also fixed, a real defect found on the way: one failed write on screen ended the writer for the session; it now keeps the lines, retries and says when a writer stopped ([wiki](docs/wiki/frontend/mobile.md#the-in-app-log)).
