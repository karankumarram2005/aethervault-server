import express from "express";
import checkAuth, {
  checkIsAdminUser,
  checkNotRegularUser,
} from "../middlewares/authMiddleware.js";
import {
  deleteUser,
  getAllUsers,
  getAvatar,
  getCurrentUser,
  login,
  logout,
  logoutAll,
  logoutById,
  register,
  removeAvatar,
  uploadAvatar,
} from "../controllers/userController.js";

const router = express.Router();

router.post("/user/register", register);

router.post("/user/login", login);

router.get("/user", checkAuth, getCurrentUser);
router.post("/user/avatar", checkAuth, uploadAvatar);
router.delete("/user/avatar", checkAuth, removeAvatar);
router.get("/user/avatar/:filename", getAvatar);

router.post("/user/logout", logout);
router.post("/user/logout-all", logoutAll);

router.get("/users", checkAuth, checkNotRegularUser, getAllUsers);

router.post(
  "/users/:userId/logout",
  checkAuth,
  checkNotRegularUser,
  logoutById
);

router.delete("/users/:userId", checkAuth, checkIsAdminUser, deleteUser);

export default router;
