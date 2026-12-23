import { createWriteStream } from "fs";
import { mkdir, readFile, rm, stat } from "fs/promises";
import path from "path";
import { PassThrough } from "stream";
import mime from "mime-types";
import {
  S3Client,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";

const LOCAL_STORAGE_ROOT = path.join(process.cwd(), "storage");

function getR2Config() {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET_NAME;

  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) {
    return null;
  }

  return { accountId, accessKeyId, secretAccessKey, bucket };
}

let cachedS3Client = null;

function getS3Client() {
  const cfg = getR2Config();
  if (!cfg) return null;
  if (!cachedS3Client) {
    cachedS3Client = new S3Client({
      region: "auto",
      endpoint: `https://${cfg.accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
    });
  }
  return { client: cachedS3Client, bucket: cfg.bucket };
}

export function isCloudStorageEnabled() {
  return Boolean(getR2Config());
}

/**
 * Stream an incoming readable stream to Cloudflare R2 (if configured)
 * or local ./storage/ directory, optionally enforcing maxBytes.
 */
export async function saveStreamToStorage(
  key,
  readableStream,
  { contentType, maxBytes } = {}
) {
  const resolvedType =
    contentType || mime.lookup(key) || "application/octet-stream";
  const r2 = getS3Client();
  const targetPath = path.join(LOCAL_STORAGE_ROOT, key);

  if (!r2) {
    await mkdir(path.dirname(targetPath), { recursive: true });
  }

  let totalBytes = 0;
  const passThrough = new PassThrough();

  readableStream.on("data", (chunk) => {
    totalBytes += chunk.length;
    if (maxBytes && totalBytes > maxBytes) {
      const err = new Error("FILE_TOO_LARGE");
      err.code = "FILE_TOO_LARGE";
      readableStream.pause();
      passThrough.destroy(err);
      return;
    }
    if (!passThrough.write(chunk)) {
      readableStream.pause();
    }
  });

  passThrough.on("drain", () => {
    if (!readableStream.destroyed) readableStream.resume();
  });

  readableStream.on("end", () => {
    if (!passThrough.destroyed) passThrough.end();
  });

  readableStream.on("error", (err) => {
    if (!passThrough.destroyed) passThrough.destroy(err);
  });

  if (r2) {
    const uploader = new Upload({
      client: r2.client,
      params: {
        Bucket: r2.bucket,
        Key: key,
        Body: passThrough,
        ContentType: resolvedType,
      },
    });
    await uploader.done();
    return { size: totalBytes };
  }

  await new Promise((resolve, reject) => {
    const writeStream = createWriteStream(targetPath);
    passThrough.pipe(writeStream);
    passThrough.on("error", async (err) => {
      writeStream.destroy();
      await rm(targetPath, { force: true }).catch(() => {});
      reject(err);
    });
    writeStream.on("error", async (err) => {
      await rm(targetPath, { force: true }).catch(() => {});
      reject(err);
    });
    writeStream.on("finish", resolve);
  });

  return { size: totalBytes };
}

/**
 * Read a stored file into a Buffer along with its byte size.
 */
export async function getStorageBuffer(key) {
  const r2 = getS3Client();
  if (r2) {
    const response = await r2.client.send(
      new GetObjectCommand({ Bucket: r2.bucket, Key: key })
    );
    const bytes = await response.Body.transformToByteArray();
    const buffer = Buffer.from(bytes);
    return { buffer, size: response.ContentLength ?? buffer.length };
  }

  const filePath = path.join(LOCAL_STORAGE_ROOT, key);
  const [buffer, fileStats] = await Promise.all([
    readFile(filePath),
    stat(filePath),
  ]);
  return { buffer, size: fileStats.size };
}

/**
 * Get byte size of a stored object (returns 0 if missing).
 */
export async function getStorageFileSize(key) {
  try {
    const r2 = getS3Client();
    if (r2) {
      const head = await r2.client.send(
        new HeadObjectCommand({ Bucket: r2.bucket, Key: key })
      );
      return head.ContentLength || 0;
    }
    const fileStats = await stat(path.join(LOCAL_STORAGE_ROOT, key));
    return fileStats.size;
  } catch {
    return 0;
  }
}

/**
 * Stream a stored object to an Express HTTP response.
 */
export async function sendStorageObject(
  key,
  res,
  { fileName, download = false } = {}
) {
  const r2 = getS3Client();
  if (r2) {
    try {
      const obj = await r2.client.send(
        new GetObjectCommand({ Bucket: r2.bucket, Key: key })
      );
      const contentType =
        obj.ContentType ||
        mime.lookup(fileName || key) ||
        "application/octet-stream";

      res.setHeader("Content-Type", contentType);
      if (obj.ContentLength != null) {
        res.setHeader("Content-Length", obj.ContentLength);
      }
      if (fileName) {
        const disposition = download ? "attachment" : "inline";
        res.setHeader(
          "Content-Disposition",
          `${disposition}; filename*=UTF-8''${encodeURIComponent(fileName)}`
        );
      }

      obj.Body.pipe(res);
      obj.Body.on("error", () => {
        if (!res.headersSent) {
          res.status(500).json({ error: "Error streaming file." });
        }
      });
      return;
    } catch {
      if (!res.headersSent) {
        res.status(404).json({ error: "File not found!" });
      }
      return;
    }
  }

  const filePath = path.join(LOCAL_STORAGE_ROOT, key);
  if (download && fileName) {
    return res.download(filePath, fileName, (err) => {
      if (!res.headersSent && err) {
        res.status(404).json({ error: "File not found!" });
      }
    });
  }

  if (fileName) {
    res.setHeader(
      "Content-Disposition",
      `inline; filename*=UTF-8''${encodeURIComponent(fileName)}`
    );
  }
  return res.sendFile(filePath, (err) => {
    if (!res.headersSent && err) {
      res.status(404).json({ error: "File not found!" });
    }
  });
}

/**
 * Delete a stored object from R2 or local disk.
 */
export async function deleteStorageObject(key) {
  const r2 = getS3Client();
  if (r2) {
    await r2.client
      .send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }))
      .catch(() => {});
    return;
  }

  await rm(path.join(LOCAL_STORAGE_ROOT, key), { force: true }).catch(() => {});
}
