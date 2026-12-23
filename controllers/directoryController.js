import Directory from "../models/directoryModel.js";
import File from "../models/fileModel.js";
import {
  deleteStorageObject,
  getStorageFileSize,
} from "../services/storageService.js";

async function getDirectoryContents(id) {
  let files = await File.find({ parentDirId: id })
    .select("extension")
    .lean();
  let directories = await Directory.find({ parentDirId: id })
    .select("_id")
    .lean();

  for (const { _id } of directories) {
    const { files: childFiles, directories: childDirectories } =
      await getDirectoryContents(_id);

    files = [...files, ...childFiles];
    directories = [...directories, ...childDirectories];
  }

  return { files, directories };
}

async function getFileSize(fileId, extension) {
  return getStorageFileSize(`${fileId.toString()}${extension}`);
}

async function buildBreadcrumbs(directoryData, rootDirId) {
  const breadcrumbs = [];
  let current = directoryData;

  while (current && current._id.toString() !== rootDirId.toString()) {
    breadcrumbs.unshift({
      id: current._id,
      name: current.name,
    });
    if (!current.parentDirId) break;
    current = await Directory.findById(current.parentDirId)
      .select("_id name parentDirId")
      .lean();
  }

  breadcrumbs.unshift({
    id: rootDirId,
    name: "My Vault",
  });

  return breadcrumbs;
}

export const getDirectory = async (req, res, next) => {
  try {
    const user = req.user;
    const _id = req.params.id || user.rootDirId.toString();
    const directoryData = await Directory.findOne({
      _id,
      userId: user._id,
    }).lean();

    if (!directoryData) {
      return res.status(404).json({
        error: "Directory not found or you do not have access to it!",
      });
    }

    const [rawFiles, directories, breadcrumbs] = await Promise.all([
      File.find({ parentDirId: directoryData._id }).lean(),
      Directory.find({ parentDirId: _id }).lean(),
      buildBreadcrumbs(directoryData, user.rootDirId),
    ]);

    const files = await Promise.all(
      rawFiles.map(async (file) => ({
        ...file,
        id: file._id,
        size: await getFileSize(file._id, file.extension),
      }))
    );

    return res.status(200).json({
      ...directoryData,
      breadcrumbs,
      files,
      directories: directories.map((dir) => ({ ...dir, id: dir._id })),
    });
  } catch (err) {
    next(err);
  }
};

export const createDirectory = async (req, res, next) => {
  const user = req.user;

  const parentDirId = req.params.parentDirId || user.rootDirId.toString();
  const dirname = req.headers.dirname || "New Folder";
  try {
    const parentDir = await Directory.findOne({
      _id: parentDirId,
      userId: user._id,
    }).lean();

    if (!parentDir)
      return res
        .status(404)
        .json({ message: "Parent Directory Does not exist!" });

    const createdDir = await Directory.create({
      name: dirname,
      parentDirId,
      userId: user._id,
    });

    return res.status(201).json({
      message: "Directory Created!",
      directory: {
        id: createdDir._id,
        name: createdDir.name,
      },
    });
  } catch (err) {
    if (err.code === 121) {
      res
        .status(400)
        .json({ error: "Invalid input, please enter valid details" });
    } else {
      next(err);
    }
  }
};

export const renameDirectory = async (req, res, next) => {
  const user = req.user;
  const { id } = req.params;
  const { newDirName } = req.body;
  try {
    await Directory.findOneAndUpdate(
      {
        _id: id,
        userId: user._id,
      },
      { name: newDirName }
    );
    res.status(200).json({ message: "Directory Renamed!" });
  } catch (err) {
    next(err);
  }
};

export const getDirectoryDetails = async (req, res, next) => {
  try {
    const { id } = req.params;
    const directoryData = await Directory.findOne({
      _id: id,
      userId: req.user._id,
    }).lean();

    if (!directoryData) {
      return res.status(404).json({ error: "Directory not found!" });
    }

    const [{ files, directories }, breadcrumbs] = await Promise.all([
      getDirectoryContents(id),
      buildBreadcrumbs(directoryData, req.user.rootDirId),
    ]);

    const sizes = await Promise.all(
      files.map((f) => getFileSize(f._id, f.extension))
    );
    const totalSize = sizes.reduce((sum, s) => sum + s, 0);

    const pathSegments = breadcrumbs.slice(1).map((b) => b.name);
    const dirPath = pathSegments.length ? `/${pathSegments.join("/")}` : "/";

    return res.status(200).json({
      id: directoryData._id,
      name: directoryData.name,
      path: dirPath,
      size: totalSize,
      numberOfFiles: files.length,
      numberOfFolders: directories.length,
      createdAt: directoryData.createdAt,
      updatedAt: directoryData.updatedAt,
    });
  } catch (err) {
    next(err);
  }
};

export const deleteDirectory = async (req, res, next) => {
  const { id } = req.params;

  try {
    const directoryData = await Directory.findOne({
      _id: id,
      userId: req.user._id,
    })
      .select("_id")
      .lean();

    if (!directoryData) {
      return res.status(404).json({ error: "Directory not found!" });
    }

    const { files, directories } = await getDirectoryContents(id);

    for (const { _id, extension } of files) {
      await deleteStorageObject(`${_id.toString()}${extension}`);
    }

    await File.deleteMany({
      _id: { $in: files.map(({ _id }) => _id) },
    });

    await Directory.deleteMany({
      _id: { $in: [...directories.map(({ _id }) => _id), id] },
    });

    return res.json({ message: "Files deleted successfully" });
  } catch (err) {
    next(err);
  }
};
