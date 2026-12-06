-- Week 7 Day 2：异步入库需要在上传时保存原文件，处理完成后再删除。
--
-- storagePath 存相对路径（相对 UPLOAD_DIR），不存绝对路径：
-- 开发机与服务器目录不同，绝对路径无法随部署迁移。
-- 历史文档没有原文件，保持 NULL。

ALTER TABLE "documents" ADD COLUMN "storagePath" TEXT;
