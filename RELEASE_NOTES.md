Version 1.4.0: now on Mac too.

- Video Downloader now runs on Mac, on both Apple chips and Intel. Download the .dmg below, open it and drag Video Downloader to Applications. The first time, macOS may say it can't verify the app: open System Settings > Privacy & Security and click Open Anyway.
- On a Mac, the app downloads its tools (yt-dlp and ffmpeg) the first time, like on Windows, and signs in to Instagram and YouTube through Chrome or Edge from Applications.
- On a Mac, "Download" in the version window opens this page when there is a newer version.

Version 1.3.1: the app is now called Video Downloader.

- The installer, the shortcuts and the Windows list of apps now say "Video Downloader", and the installer is in US English.
- Updating keeps everything: your history, settings, folder and connected accounts stay where they were. The AI (MCP) setup keeps working, because the program file is still BaixadorDeVideos.exe.
- English texts in the app now use US spelling ("recognized", "minimize").

Version 1.3.0: English, Spanish and Portuguese, and updates from inside the app.

- The app now speaks English (the new default), Portuguese and Spanish. Pick the language at the top right; it is remembered. If you already used the app before, it stays in Portuguese until you change it.
- The version shows at the top right. Click it to check for a new version; "Update now" downloads it, checks that it is exactly the file published here, installs it and reopens the app. Your history, folder and connected accounts stay. The app also checks once on its own a few seconds after it opens.
- Your Instagram and YouTube sign-ins stay only on your computer; they are never part of the app or of this page.

Version 1.2.1: YouTube asking for a robot check.

- When YouTube asks for a robot check (it happens after many downloads in a row from the same internet address), the app stops right away instead of failing over and over, waits a while (5, then 10, then 15 minutes, showing how long is left) and picks up on its own where it left off. Videos that hit this error go back to the queue.
- If YouTube still keeps blocking, the download stops and tells you: wait a few hours and click "Continue where it stopped".
- Short pauses between YouTube videos, so the site doesn't think it's a robot. Each video still downloads at the same speed.
- Downloads still don't use your account.

Version 1.2.0: complete and faster Instagram collections.

- Photos and carousels: each post with several pages (photos, videos or a mix) becomes a folder of its own inside the collection's folder, with every page in order (01.jpg, 02.mp4…) and a legenda.txt with the caption, the author and the post's link. A post with a single video is still one file, now with its caption in a .txt next to it.
- Faster: Instagram posts are downloaded straight from Instagram's file servers, 4 at a time, without the account. If a video's address no longer works, it is downloaded the old way.
- Posts from private profiles that are in your collections are now downloaded too.
- Photo posts (and posts from private profiles) that earlier versions skipped are not fetched again: in a collection, the ones between videos already downloaded count as "already seen". Posts saved later and the ones the download hadn't reached yet are downloaded.
- Disk space estimate, for YouTube channels and playlists too: it shows during the download (how much it will still take and how much is free). If it is more than the free space, the app asks before starting whether to go on.
- "Start over": sends the list's files to the Windows Recycle Bin (you can get them back), forgets its history and downloads everything again.

Version 1.1.4: Instagram collections show up again.

- Instagram turned off the address the app used to list collections (it started answering "page not found"). The app now reads the collections from your "Saved" page, opened hidden in the same Chrome/Edge you signed in with.
- Each collection's posts come from the list of all your saved posts, filtered by collection, when the collection's old address doesn't answer either.
- Your user name is read from the site once and kept, without the request Instagram was refusing ("asked for a pause").
- The hidden browser presents itself as regular Chrome/Edge and, if its profile lost the sign-in, gets the cookies the app kept.
- The log records what Instagram answered and how many collections were read. No need to connect again.

Version 1.1.3: Instagram collections show up after connecting.

- In 1.1.2, signing in through the browser worked, but Instagram refused the app's requests ("asked you to sign in again") because they didn't come from the same browser as the sign-in. Now the list of collections and posts is read by the same Chrome/Edge you signed in with, opened hidden with no window, as if it were the Instagram page asking.
- If you connected in 1.1.2, you don't need to sign in again.
- If Instagram refuses something, the reason is recorded in "Show technical details" > "Open log file".

Version 1.1.2: sign in to Instagram (and YouTube) through the browser.

- Instagram froze sign-ins made inside the app's window, right after "I'm not a robot". Now "Connect Instagram" opens your computer's Chrome or Edge in a window separate from yours (without your bookmarks or other accounts), only for you to sign in. As soon as you're in, it closes on its own and the app can see your collections.
- The account is still used only to list posts; videos are downloaded without it.
- If you prefer, you can still choose "Use the program's window".

Version 1.1.1: fixes the Instagram sign-in.

- The sign-in window froze after "I'm not a robot". Now it presents itself to Instagram as the Chrome it really is (before, it claimed to be an old version, which made the check suspicious) and allows the extra windows the check uses.
- The sign-in window is bigger, and if a page freezes you can press F5 to reload or Alt+← to go back.
- This applies to the optional YouTube sign-in too.

Version 1.1: Instagram, optional YouTube and use with AI (MCP).

- **Saved Instagram collections**: click "Connect Instagram", sign in on Instagram's own site (your password never passes through the app) and use "My Instagram collections" to choose which to download. The account is only used to **list** posts; each video is downloaded from its public link, without the account. Single posts and reels work without connecting anything.
- **Optional YouTube**: connecting YouTube is only for reading private playlists (or "Watch later"). Videos are still downloaded without the account.
- **History**: everything downloaded is kept, and isn't downloaded again even if the file left the folder. "See or clear the history" shows, searches and removes items.
- **Use with AI (MCP)**: with the app open, Claude Code, Claude Desktop and Codex can list and download videos through it. The "Use with AI" window has the command and the configuration ready to copy. With `BaixadorDeVideos.exe --mcp` the app opens on its own when the AI needs it.
- AI requests join a queue and show up in the window with the same progress.

Version 1.0.0: first release.

- Paste links to a channel, a tab (/videos, /shorts), a playlist or a video; it finds every video and downloads them to the folder you choose.
- MP4 in the best quality, up to 1080p, up to 720p, or audio only as MP3.
- Progress of each video and of the whole list, speed, time left, and a summary at the end with the reasons for any failures.
- Skips videos already in the folder; Stop and Continue where it stopped.
- The first time, it downloads its tools (yt-dlp and ffmpeg), about 1 minute.
