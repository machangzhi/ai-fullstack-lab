-- Week 7 Day 1：知识库、文档归属与入库任务表。
--
-- 结构变化：
--   knowledge_bases        知识库（按 ownerId 隔离）
--   documents              新增 knowledgeBaseId，删除知识库时级联删除文档
--   ingestion_tasks        入库任务状态机（QUEUED/PROCESSING/SUCCEEDED/FAILED）
--
-- 历史数据：
--   Week 7 之前的 documents 没有知识库归属。迁移时取最早注册的用户创建一个
--   「默认知识库」并把历史文档归档进去；如果数据库还没有任何用户，
--   说明也没有通过 API 上传过文档，插入与更新都会是空操作。
--   若出现「有文档但无用户」的异常数据，下面的 SET NOT NULL 会直接失败，
--   让迁移停在事务里回滚，而不是静默丢失归属关系。

-- CreateEnum
CREATE TYPE "IngestionTaskStatus" AS ENUM ('QUEUED', 'PROCESSING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "knowledge_bases" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "ownerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "knowledge_bases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ingestion_tasks" (
    "id" TEXT NOT NULL,
    "documentId" TEXT NOT NULL,
    "status" "IngestionTaskStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ingestion_tasks_pkey" PRIMARY KEY ("id")
);

-- AlterTable：先允许为空，回填后再收紧为 NOT NULL
ALTER TABLE "documents" ADD COLUMN "knowledgeBaseId" TEXT;

-- 历史文档归档到默认知识库
INSERT INTO "knowledge_bases" ("id", "name", "description", "ownerId", "createdAt", "updatedAt")
SELECT
    'kb_default',
    '默认知识库',
    'Week 7 迁移时自动创建，用于归档此前上传的文档',
    "id",
    CURRENT_TIMESTAMP,
    CURRENT_TIMESTAMP
FROM "users"
ORDER BY "createdAt" ASC
LIMIT 1;

UPDATE "documents"
SET "knowledgeBaseId" = 'kb_default'
WHERE "knowledgeBaseId" IS NULL;

ALTER TABLE "documents" ALTER COLUMN "knowledgeBaseId" SET NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "knowledge_bases_ownerId_name_key" ON "knowledge_bases"("ownerId", "name");

-- CreateIndex
CREATE INDEX "knowledge_bases_ownerId_updatedAt_idx" ON "knowledge_bases"("ownerId", "updatedAt");

-- CreateIndex
CREATE INDEX "documents_knowledgeBaseId_createdAt_idx" ON "documents"("knowledgeBaseId", "createdAt");

-- CreateIndex
CREATE INDEX "ingestion_tasks_status_createdAt_idx" ON "ingestion_tasks"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ingestion_tasks_documentId_createdAt_idx" ON "ingestion_tasks"("documentId", "createdAt");

-- AddForeignKey
ALTER TABLE "knowledge_bases" ADD CONSTRAINT "knowledge_bases_ownerId_fkey"
    FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documents" ADD CONSTRAINT "documents_knowledgeBaseId_fkey"
    FOREIGN KEY ("knowledgeBaseId") REFERENCES "knowledge_bases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ingestion_tasks" ADD CONSTRAINT "ingestion_tasks_documentId_fkey"
    FOREIGN KEY ("documentId") REFERENCES "documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;
