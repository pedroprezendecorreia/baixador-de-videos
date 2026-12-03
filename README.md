# Video Downloader

A Windows and Mac app that downloads **every video** from a YouTube channel, a channel tab (`/videos`, `/shorts`, `/streams`), a playlist or a single video, Instagram posts and reels, and your **saved Instagram collections**, into a folder you choose. Claude and Codex can use it too (MCP).

The app speaks **English** (default), **Portuguese** and **Spanish**. Pick the language at the top right; your choice is remembered.

> **Use it responsibly.** Download only content you own or have permission to download. YouTube's and Instagram's terms of service limit downloading and automated access, and most videos are protected by copyright: don't re-upload or share what you download without the owner's permission. You are responsible for how you use this app. It is a personal project, not affiliated with or endorsed by YouTube, Google, Instagram or Meta, and it comes with no warranty.

## How to use

1. Install it from this repository's **Releases** page:
   - **Windows:** run `Video-Downloader-Setup-<version>.exe`. If Windows shows "Windows protected your PC", click **More info**, then **Run anyway**. (The app isn't signed with a paid certificate yet, so Windows doesn't know it.)
   - **Mac** (Apple chips and Intel): open `Video-Downloader-<version>-mac.dmg` and drag **Video Downloader** to **Applications**. The first time you open it, macOS may say it can't verify the app: open **System Settings > Privacy & Security**, scroll down and click **Open Anyway**. (The app isn't notarized by Apple yet.)
2. Paste the links, one per line. For example:
   - `https://www.youtube.com/@DesignFromHuman/shorts`
   - `https://www.youtube.com/@DesignFromHuman/videos`
   - `https://www.youtube.com/playlist?list=PLJRXIx8DeooZNpJwVcUCBqSAVlNE7MB-b`
3. Choose the folder and the format (MP4 in the best quality, up to 1080p, up to 720p, or audio only as MP3).
4. Click **Download all**.

The app shows what it is doing the whole time: how many videos it found, which one is downloading, the percentage of each and of the whole list, speed, time left, and at the end a summary of what worked and what failed (with the reason in plain words). The Windows taskbar button (or the Mac Dock icon) shows the progress too.

- Each channel or playlist goes to its own subfolder (you can turn this off).
- Videos already in the folder are skipped, so you can run the same channel again to get only the new ones.
- **Stop** interrupts; then **Continue where it stopped** finishes the rest.
- Files are named `Video title [id].mp4`.

## Updates

The version shows at the top right. Click it to **check for updates**. When a newer version is out, **Update now** (on Windows) downloads its installer from this repository's Releases, checks that it is byte-for-byte the file published here, installs it quietly and reopens the app. On a Mac, **Download** opens the release page: open the new `.dmg` and drag the app to Applications, replacing the old one. Your history, folder, language and connected accounts stay. The app also checks once by itself a few seconds after it opens.

## Connected Instagram and YouTube (optional)

To sign in, the app opens the computer's Chrome or Edge (on a Mac, from Applications) in a separate window (its own profile, without your bookmarks or other accounts); when you finish signing in, it copies the session into the app and closes the browser. Your password never passes through the app. The accounts are used **only to list**: your saved Instagram collections and private YouTube playlists. Files are never downloaded with the account: collection posts come straight from Instagram's file servers (4 at a time), using the addresses the list already has, and YouTube videos come from their public link. A post with a single video becomes one file (with a `.txt` of the caption next to it); photos and carousels (several pages, photo or video) become a folder of their own, `Title [code]`, with `01.jpg`, `02.mp4`… and `legenda.txt`.

Before downloading, the app estimates how much space the list will take (from each video's length and the number of photos, adjusted by what it already downloaded) and asks whether to go on when that is more than the free space. **Start over** sends the list's files to the Recycle Bin, forgets its history and downloads everything again.

## Privacy

Everything personal stays on **your** computer, in `%APPDATA%\Baixador de Vídeos` on Windows or `~/Library/Application Support/Baixador de Vídeos` on a Mac (the folder keeps the app's original Portuguese name, so updating from older versions loses nothing): your sign-ins (Instagram, YouTube), your history, your settings and the log. None of it is part of the app, of the installer or of this repository, so nobody who downloads the app gets your accounts or data. The app talks only to YouTube, Instagram and GitHub (to download its tools and check for updates).

## History

Everything downloaded is listed in `%APPDATA%\Baixador de Vídeos\historico.jsonl`. With "Skip what I downloaded before" on, nothing in the history is downloaded again, even if the file left the folder.

## Use with AI (MCP)

While the app is open there is an MCP server at `http://127.0.0.1:47890/mcp` (only this computer can reach it). Tools (their names are in Portuguese): `listar_videos` (list videos), `baixar` (download), `status`, `parar` (stop), `instagram_colecoes` (Instagram collections), `instagram_baixar_colecao` (download a collection), `historico` (history).

The simplest way is to use the app itself as the bridge; it opens by itself if it is closed:

```bash
claude mcp add --scope user baixador -- "<folder where the app is installed>\BaixadorDeVideos.exe" --mcp
```

On a Mac the program is `/Applications/Video Downloader.app/Contents/MacOS/Video Downloader`.

The **Use with AI** window shows that command with the right path, the Claude Desktop JSON and the Codex `config.toml` snippet.

## How it works

Like Music Tag Player: it uses [yt-dlp](https://github.com/yt-dlp/yt-dlp), downloaded the first time and updated every 3 days, and the app itself is the JavaScript runtime YouTube now requires (`--js-runtimes node:<the .exe>` with `ELECTRON_RUN_AS_NODE`). To join picture and sound into MP4 (and for MP3) it also downloads ffmpeg the first time (~90 MB; on a Mac, the static builds from [ffmpeg.martin-riedl.de](https://ffmpeg.martin-riedl.de)). Everything lives in `%APPDATA%\Baixador de Vídeos\bin`.

| File | What it has |
| --- | --- |
| `src/main/i18n.cjs` | Every text in English, Portuguese and Spanish |
| `src/main/updater.cjs` | Checks the latest GitHub release, downloads and verifies the installer |
| `src/main/ytdlp.cjs` | Links, yt-dlp arguments and reading what it prints |
| `src/main/tools.cjs` | Downloads and updates yt-dlp and ffmpeg |
| `src/main/job.cjs` | One run: prepare, list, download, stop, retry |
| `src/main/history.cjs` | History of what was downloaded |
| `src/main/instagram.cjs` | Reads saved Instagram collections (the list of posts and the file addresses) |
| `src/main/direct.cjs` | Downloads files straight from the file server, several at a time |
| `src/main/accounts.cjs` | Instagram and YouTube sign-in in the app's own sessions |
| `src/main/mcp.cjs` | Local MCP server for Claude and Codex |
| `src/mcp/bridge.cjs` | stdio bridge used by `BaixadorDeVideos.exe --mcp` |
| `src/main/main.cjs` | Window, request queue, accounts, MCP, updates, taskbar, self test |
| `src/renderer/` | The screen (HTML/CSS/JS) |

## Development

```bash
npm ci
npm start            # opens the app
npm test             # tests
npm run dist         # builds the Windows installer into release/
npm run dist:mac     # builds the Mac .dmg (on a Mac)
```

Test with the real yt-dlp without needing YouTube (videos served locally):

```bash
cd tests/fixtures && python -m http.server 8766 &
BAIXADOR_TEST_YTDLP=/path/to/yt-dlp BAIXADOR_TEST_SITE=http://127.0.0.1:8766 npm test
```

On every push, GitHub Actions builds the app on a Windows machine and on a Mac, installs it, and runs the installed app for real (`scripts/selftest.cjs`): local videos, MP3, and 2 videos from each YouTube link above, with screenshots of each step. When the version in `package.json` changes, a push to `main` publishes the installer to Releases, which is where **Check for updates** finds it. The real-YouTube test is often blocked on GitHub's machine ("confirm you're not a bot", because of the datacenter IP), so it does not block publishing.

## License

[MIT](LICENSE). The software comes "as is", without warranty of any kind; see the license for details. yt-dlp and ffmpeg, which the app downloads on first use, have their own licenses.
