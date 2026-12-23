import { createWriteStream } from "fs";
import { mkdir, readFile, rm, stat } from "fs/promises";
import path from "path";
import { PassThrough } from "stream";
import mongoose from "mongoose";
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

function getStorageMode() {
  const explicit = process.env.STORAGE_DRIVER?.toLowerCase();
  if (explicit === "r2" && getR2Config()) return "r2";
  if (explicit === "gridfs") return "gridfs";
  if (explicit === "local") return "local";

  if (getR2Config()) return "r2";
  if (process.env.NODE_ENV === "production") return "gridfs";
  return "local";
}

function getGridFSBucket() {
  if (!mongoose.connection?.db) {
    throw new Error("Database connection is not ready for GridFS.");
  }
  return new mongoose.mongo.GridFSBucket(mongoose.connection.db, {
    bucketName: "vaultStorage",
  });
}

async function findGridFSFile(bucket, key) {
  const docs = await bucket
    .find({ filename: key })
    .sort({ uploadDate: -1 })
    .limit(1)
    .toArray();
  return docs[0] || null;
}

export function isCloudStorageEnabled() {
  const mode = getStorageMode();
  return mode === "r2" || mode === "gridfs";
}

/**
 * Stream an incoming readable stream to Cloudflare R2, MongoDB GridFS
 * (zero-cost permanent cloud default in production), or local ./storage/.
 */
export async function saveStreamToStorage(
  key,
  readableStream,
  { contentType, maxBytes } = {}
) {
  const resolvedType =
    contentType || mime.lookup(key) || "application/octet-stream";
  const mode = getStorageMode();
  const targetPath = path.join(LOCAL_STORAGE_ROOT, key);

  if (mode === "local") {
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

  if (mode === "r2") {
    const r2 = getS3Client();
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

  if (mode === "gridfs") {
    const bucket = getGridFSBucket();
    // Replace any stale file with the same key
    const existing = await bucket.find({ filename: key }).toArray();
    for (const doc of existing) {
      await bucket.delete(doc._id).catch(() => {});
    }

    await new Promise((resolve, reject) => {
      const uploadStream = bucket.openUploadStream(key, {
        metadata: { contentType: resolvedType },
      });
      passThrough.pipe(uploadStream);
      passThrough.on("error", (err) => {
        uploadStream.destroy(err);
        reject(err);
      });
      uploadStream.on("error", reject);
      uploadStream.on("finish", resolve);
    });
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
  const mode = getStorageMode();

  if (mode === "r2") {
    const r2 = getS3Client();
    const response = await r2.client.send(
      new GetObjectCommand({ Bucket: r2.bucket, Key: key })
    );
    const bytes = await response.Body.transformToByteArray();
    const buffer = Buffer.from(bytes);
    return { buffer, size: response.ContentLength ?? buffer.length };
  }

  if (mode === "gridfs") {
    const bucket = getGridFSBucket();
    const doc = await findGridFSFile(bucket, key);
    if (!doc) {
      const err = new Error("File not found in storage");
      err.status = 404;
      throw err;
    }

    const chunks = [];
    await new Promise((resolve, reject) => {
      const stream = bucket.openDownloadStream(doc._id);
      stream.on("data", (chunk) => chunks.push(chunk));
      stream.on("error", reject);
      stream.on("end", resolve);
    });
    const buffer = Buffer.concat(chunks);
    return { buffer, size: doc.length ?? buffer.length };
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
    const mode = getStorageMode();
    if (mode === "r2") {
      const r2 = getS3Client();
      const head = await r2.client.send(
        new HeadObjectCommand({ Bucket: r2.bucket, Key: key })
      );
      return head.ContentLength || 0;
    }
    if (mode === "gridfs") {
      const bucket = getGridFSBucket();
      const doc = await findGridFSFile(bucket, key);
      return doc?.length || 0;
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
  const mode = getStorageMode();

  if (mode === "r2") {
    const r2 = getS3Client();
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

  if (mode === "gridfs") {
    try {
      const bucket = getGridFSBucket();
      const doc = await findGridFSFile(bucket, key);
      if (!doc) {
        return res.status(404).json({ error: "File not found!" });
      }

      const contentType =
        doc.metadata?.contentType ||
        mime.lookup(fileName || key) ||
        "application/octet-stream";

      res.setHeader("Content-Type", contentType);
      if (doc.length != null) {
        res.setHeader("Content-Length", doc.length);
      }
      if (fileName) {
        const disposition = download ? "attachment" : "inline";
        res.setHeader(
          "Content-Disposition",
          `${disposition}; filename*=UTF-8''${encodeURIComponent(fileName)}`
        );
      }

      const downloadStream = bucket.openDownloadStream(doc._id);
      downloadStream.on("error", () => {
        if (!res.headersSent) {
          res.status(500).json({ error: "Error streaming file." });
        }
      });
      downloadStream.pipe(res);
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
 * Delete a stored object from R2, GridFS, or local disk.
 */
export async function deleteStorageObject(key) {
  const mode = getStorageMode();

  if (mode === "r2") {
    const r2 = getS3Client();
    await r2.client
      .send(new DeleteObjectCommand({ Bucket: r2.bucket, Key: key }))
      .catch(() => {});
    return;
  }

  if (mode === "gridfs") {
    try {
      const bucket = getGridFSBucket();
      const docs = await bucket.find({ filename: key }).toArray();
      for (const doc of docs) {
        await bucket.delete(doc._id).catch(() => {});
      }
    } catch {
      // Ignore cleanup errors
    }
    return;
  }

  await rm(path.join(LOCAL_STORAGE_ROOT, key), { force: true }).catch(() => {});
}
