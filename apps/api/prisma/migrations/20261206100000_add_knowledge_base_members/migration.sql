-- Week 7 Day 4：知识库级权限。
--
-- 设计：
--   OWNER 由 knowledge_bases.ownerId 隐式表达，不写入成员表；
--   knowledge_base_members 只记录 VIEWER / EDITOR，避免出现两个 owner。
--
-- 隔离：
--   检索必须带上「当前用户可访问的知识库 ID」，因此每个用户都需要能快速
--   反查自己的成员关系，这里按 userId 建索引。

CREATE TYPE "KnowledgeBaseRole" AS ENUM ('VIEWER', 'EDITOR');

CREATE TABLE "knowledge_base_members" (
    "id" TEXT NOT NULL,
    "knowledgeBaseId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "KnowledgeBaseRole" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "knowledge_base_members_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "knowledge_base_members_knowledgeBaseId_userId_key"
    ON "knowledge_base_members"("knowledgeBaseId", "userId");

CREATE INDEX "knowledge_base_members_userId_idx" ON "knowledge_base_members"("userId");

ALTER TABLE "knowledge_base_members" ADD CONSTRAINT "knowledge_base_members_knowledgeBaseId_fkey"
    FOREIGN KEY ("knowledgeBaseId") REFERENCES "knowledge_bases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "knowledge_base_members" ADD CONSTRAINT "knowledge_base_members_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
