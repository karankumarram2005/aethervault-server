import path from "path";
import Directory from "../models/directoryModel.js";
import File from "../models/fileModel.js";
import { analyzePdf, askPdfQuestion } from "../services/pdfAssistantService.js";
import {
  deleteStorageObject,
  getStorageFileSize,
  saveStreamToStorage,
  sendStorageObject,
} from "../services/storageService.js";

async function buildItemPath(parentDirId, rootDirId) {
  const segments = [];
  let currentId = parentDirId;

  while (currentId && currentId.toString() !== rootDirId.toString()) {
    const dir = await Directory.findById(currentId)
      .select("name parentDirId")
      .lean();
    if (!dir) break;
    segments.unshift(dir.name);
    currentId = dir.parentDirId;
  }

  return segments.length ? `/${segments.join("/")}` : "/";
}

export const uploadFile = async (req, res, next) => {
  const parentDirId = req.params.parentDirId || req.user.rootDirId;
  let insertedFile = null;
  let storageKey = "";

  try {
    const parentDirData = await Directory.findOne({
      _id: parentDirId,
      userId: req.user._id,
    });

    if (!parentDirData) {
      return res.status(404).json({ error: "Parent directory not found!" });
    }

    const rawFilename = req.headers.filename || "untitled";
    let filename = rawFilename;
    if (req.headers["x-filename-encoded"] === "1") {
      try {
        filename = decodeURIComponent(rawFilename);
      } catch {
        filename = rawFilename;
      }
    }
    const extension = path.extname(filename);

    insertedFile = await File.create({
      extension,
      name: filename,
      parentDirId: parentDirData._id,
      userId: req.user._id,
    });

    const fileId = insertedFile.id;
    storageKey = `${fileId}${extension}`;

    const { size } = await saveStreamToStorage(storageKey, req, {
      contentType: req.headers["content-type"],
    });

    return res.status(201).json({
      message: "File Uploaded",
      file: {
        id: fileId,
        name: filename,
        extension,
        size,
      },
    });
  } catch (err) {
    if (insertedFile?._id) {
      await File.deleteOne({ _id: insertedFile._id }).catch(() => {});
    }
    if (storageKey) {
      await deleteStorageObject(storageKey);
    }
    console.log(err);
    if (!res.headersSent) next(err);
  }
};

export const getFile = async (req, res) => {
  const { id } = req.params;
  const fileData = await File.findOne({
    _id: id,
    userId: req.user._id,
  }).lean();
  if (!fileData) {
    return res.status(404).json({ error: "File not found!" });
  }

  const storageKey = `${id}${fileData.extension}`;
  return sendStorageObject(storageKey, res, {
    fileName: fileData.name,
    download: req.query.action === "download",
  });
};

export const renameFile = async (req, res, next) => {
  const { id } = req.params;
  const file = await File.findOne({
    _id: id,
    userId: req.user._id,
  });

  // Check if file exists
  if (!file) {
    return res.status(404).json({ error: "File not found!" });
  }

  try {
    file.name = req.body.newFilename;
    await file.save();
    return res.status(200).json({ message: "Renamed" });
  } catch (err) {
    console.log(err);
    err.status = 500;
    next(err);
  }
};

export const deleteFile = async (req, res, next) => {
  const { id } = req.params;
  const file = await File.findOne({
    _id: id,
    userId: req.user._id,
  }).select("extension");

  if (!file) {
    return res.status(404).json({ error: "File not found!" });
  }

  try {
    await deleteStorageObject(`${id}${file.extension}`);
    await file.deleteOne();
    return res.status(200).json({ message: "File Deleted Successfully" });
  } catch (err) {
    next(err);
  }
};

export const getFileDetails = async (req, res, next) => {
  try {
    const { id } = req.params;
    const file = await File.findOne({
      _id: id,
      userId: req.user._id,
    }).lean();

    if (!file) {
      return res.status(404).json({ error: "File not found!" });
    }

    const size = await getStorageFileSize(`${id}${file.extension}`);
    const dirPath = await buildItemPath(file.parentDirId, req.user.rootDirId);

    return res.status(200).json({
      id: file._id,
      name: file.name,
      extension: file.extension,
      path: dirPath === "/" ? `/${file.name}` : `${dirPath}/${file.name}`,
      size,
      createdAt: file.createdAt,
      updatedAt: file.updatedAt,
    });
  } catch (err) {
    next(err);
  }
};

export const summarizePdf = async (req, res, next) => {
  try {
    const { id } = req.params;
    const file = await File.findOne({
      _id: id,
      userId: req.user._id,
    }).lean();

    if (!file) {
      return res.status(404).json({ error: "File not found!" });
    }

    if (file.extension.toLowerCase() !== ".pdf") {
      return res.status(400).json({
        error: "PDF Assistant only supports .pdf files.",
      });
    }

    const summary = await analyzePdf(`${id}${file.extension}`, file.name);
    return res.status(200).json(summary);
  } catch (err) {
    next(err);
  }
};

export const askPdf = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { question } = req.body;

    if (!question || !question.trim()) {
      return res.status(400).json({ error: "Please enter a question." });
    }

    const file = await File.findOne({
      _id: id,
      userId: req.user._id,
    }).lean();

    if (!file) {
      return res.status(404).json({ error: "File not found!" });
    }

    if (file.extension.toLowerCase() !== ".pdf") {
      return res.status(400).json({
        error: "PDF Assistant only supports .pdf files.",
      });
    }

    const response = await askPdfQuestion(
      `${id}${file.extension}`,
      file.name,
      question
    );
    return res.status(200).json(response);
  } catch (err) {
    next(err);
  }
};
