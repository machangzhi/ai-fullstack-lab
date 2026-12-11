-- Week 7 Day 5：知识库查询审计与指标。
--
-- 只存指标与截断后的检索语句，不存回答正文、文档切片或密钥。
-- 索引按「用户 + 时间」与「时间」建立：
--   前者服务个人用量页，后者服务全局清理与按天统计。

CREATE TYPE "KnowledgeQueryMode" AS ENUM ('SEARCH', 'ASK');

CREATE TABLE "knowledge_query_logs" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "knowledgeBaseId" TEXT,
    "mode" "KnowledgeQueryMode" NOT NULL,
    "retrievalQuery" VARCHAR(500) NOT NULL,
    "rewriteApplied" BOOLEAN NOT NULL DEFAULT false,
    "hitCount" INTEGER NOT NULL DEFAULT 0,
    "topSimilarity" DOUBLE PRECISION,
    "embeddingMs" INTEGER NOT NULL DEFAULT 0,
    "searchMs" INTEGER NOT NULL DEFAULT 0,
    "generationMs" INTEGER NOT NULL DEFAULT 0,
    "totalMs" INTEGER NOT NULL DEFAULT 0,
    "promptTokens" INTEGER NOT NULL DEFAULT 0,
    "completionTokens" INTEGER NOT NULL DEFAULT 0,
    "totalTokens" INTEGER NOT NULL DEFAULT 0,
    "refused" BOOLEAN NOT NULL DEFAULT false,
    "errorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "knowledge_query_logs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "knowledge_query_logs_userId_createdAt_idx"
    ON "knowledge_query_logs"("userId", "createdAt");

CREATE INDEX "knowledge_query_logs_createdAt_idx"
    ON "knowledge_query_logs"("createdAt");

ALTER TABLE "knowledge_query_logs" ADD CONSTRAINT "knowledge_query_logs_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
