# Server file management

Click the **folder icon** on a machine row, or open the machine details and click **Files**. The browser opens `/data/home` by default; you can type an absolute path, go up a level, enter a directory or preview text. When several accounts can reach the same machine, you can switch the acting account.

## Uploading to a chosen directory

1. Click **Upload files** and enter the **target directory**, for example `/data/home/workspace/assets`.
2. Select one or more files. The final path is the target directory plus the original file name; the list shows the full destination path for each file.
3. If needed, tick **Create missing folders automatically**, then click **Start upload**.
4. Files upload in sequence with individual progress. Large files are split into 16 MiB chunks, each verified and uploaded in turn; after progress reaches 100% the panel still waits for the server to merge, verify the complete file and confirm that it was saved.
5. If the target already exists, that file stops first and shows a conflict with an **Overwrite** button; it can only overwrite after you click. The other files keep uploading. A failed chunk is not resent automatically; clicking **Continue upload** first checks the chunks already saved.

A single file can be up to **20 GiB**. Files up to **95 MiB** use the original direct-upload path and larger files are chunked automatically. The 95 MiB figure is the panel's threshold to leave headroom under Cloudflare's **100 MB per request** limit on the Free and Pro plans; it is not an InstaBox file limit. InstaBox's official single-upload endpoint allows **5 GiB**. Chunks pass through Cloudflare separately and the complete file is merged on the InstaBox machine, so the whole large file is never one Cloudflare request.

Keep the page open while uploading. If a large upload is interrupted, click **Continue upload**, or refresh the page and select the original file again with the **same name, size and modification time** and the same target directory, to resume. The browser computes SHA-256 for each chunk and compares it with the record saved on the server, so only chunks that have not been saved are transferred again. The task record is stored in the current browser's site storage and contains an encrypted task ticket and file metadata, not the API key or local file contents; if browser storage is disabled, you can only resume within the current page.

Clicking **Cancel upload** stops the browser transfer and waiting, but chunks already saved are kept. **A merge that has already started on the server may still finish**; continuing the upload again queries the result and does not merge a completed task twice. After switching accounts or closing the window, the task still appears under the machine's **Pending uploads**. **Clean up parts** frees the temporary space; it does not delete the final file, and it refuses to run while a merge is in progress.

Chunks are placed in a private temporary directory named `.instabox-upload-<taskID>` under the target directory. During a merge the chunks and the complete temporary file must fit at the same time, so leave at least about **twice the file size** free, plus the old target file and any chunks from failed attempts. The temporary directory is removed after a successful save once the browser receives the result; after a network drop or a failed cleanup, clean it up manually later. Clearing browser site storage loses the resume record; use file management to check for and delete any leftover task directories.

For large files, the merge verifies the size and SHA-256 of every chunk, computes the SHA-256 of the complete file, and only then publishes the final name. Without an authorized overwrite it publishes through an atomic hard link on the same filesystem, so a target that appears at the same time is not overwritten. With confirmed overwrite it replaces the target with an atomic rename. A large-file target cannot be a directory, symbolic link or special file. Small files are still received as a temporary file by the official endpoint and then replace the target; the same-name pre-check and upload for small files are not atomic and may follow a target symlink, so use unique file names when several tools write concurrently.

## Other operations

- **Browse and preview**: a directory returns at most 5,000 entries, and text previews are limited to 256 KiB with a notice when truncated. Download binary files to inspect them. Symbolic links can be opened, and the path bar shows the real path after the platform resolves it.
- **Download**: downloads the complete file through the browser and preserves the binary bytes. Remote HTML, SVG and similar content are downloaded as attachments; the text preview only shows the original text.
- **New folder**: creates one directory level in the current directory. An existing name or insufficient permission reports an error.
- **Rename**: changes the name within the same directory and does not overwrite an existing file or directory.
- **Delete**: requires typing the full path to confirm. Deleting a directory includes its subdirectories and files; deleting a symbolic link removes only the link. There is no recycle bin, and the root directory cannot be deleted or renamed.

Paths must be absolute, at most 4,096 bytes, and must not contain `.`, `..` or control characters. New file names can be at most 255 bytes and support Unicode, spaces and ordinary punctuation. Existing files with control characters can be displayed but cannot be operated on from the panel.

File management requires the API key permission **`machines:write`**. Platform directory reads and previews may use root, while uploads, downloads and modifications use the machine's login user, so being able to see a file does not guarantee that you can modify or download it. A machine that has been auto-paused while idle may be resumed by the platform when files are accessed; for any other non-running state, start or resume it in the panel first.

## Implementation and verification

The panel keeps using the existing login and CSRF checks. Directory and preview calls use the official `GET /v1/machines/{id}/files`; downloads use `/files/content`; uploads use `PUT /files`. For small files it checks the byte count and SHA-256 format returned upstream; for large files the browser and the server each verify every chunk's SHA-256, and the complete-file hash is computed on the server.

InstaBox has no native chunk-merge endpoint. The panel combines its file upload and `/exec` endpoints: chunks are saved through the file API, then the machine's existing **bash, GNU coreutils and flock** perform verification, merging, mutual exclusion and renaming. Cloudflare only handles authentication, streaming and status queries; it **does not execute system commands, does not need Python and installs no background service**. The merge is a temporary background task on the machine; status and completion receipts are written to the task directory so a single Cloudflare request is not held open for a long time, and the task can be rebuilt and queried after an interruption.

Upload tickets are encrypted with the panel's existing data key and bound to the account, machine and task parameters, and every request still requires a valid login and the corresponding account permission. The task directory carries an identity marker, and paths, chunk indices and byte counts are validated. The merge script is fixed, and all paths and names are passed as separate arguments rather than as a user-supplied shell string. Cleanup only removes files created by the task and refuses to run if extra files or directories are found.

New folder, rename and delete run fixed GNU `mkdir`, `mv` and `rm` argument lists through the official `/exec`, with file names sent as separate arguments: no shell string concatenation and no sudo. Rename uses `--no-clobber --no-target-directory --verbose` and recognizes the "same name skipped" case; delete does not cross filesystems, and the full-path confirmation cannot replace an atomic conditional delete in the filesystem. After a failure or timeout the error is kept and the directory is refreshed; the command is not repeated automatically.

The upload endpoint alone accepts `application/octet-stream`; other APIs keep the 8 KiB JSON request limit. Streaming uploads check the declared length, the actual byte count and interruption at the same time, without buffering the whole upload in Worker memory. Downloads only return the permitted attachment response headers and do not forward upstream cookies or credentials.

No new D1 table, environment variable or server daemon is required. New folder, rename and delete require GNU coreutils, and chunked upload additionally needs the existing bash and flock. Demo mode simulates files and chunks only in the current page's memory, uses a placeholder for the complete-file hash and never reads or writes a real server; refreshing the page loses demo chunks.

Verification entry points: `npm test`, `node tools/browser-check.mjs`, `npm run build` and `npm run worker:check`. You can also run `node --import tsx tools/upload-assembly-check.mjs` to actually merge a 128 MiB file on Linux (using an existing WSL Ubuntu on Windows) and check the SHA-256, overwrite protection, interruption recovery and cleanup scope. The browser check uploads a 100 MiB file over HTTP in chunks and verifies resuming after a refresh. The real InstaBox and Cloudflare deployment path still needs post-deployment verification.
