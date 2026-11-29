"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { workflowOutputMarkdown } from "../lib/workflow-output";

export function WorkflowOutputRenderer({ value, className = "workflow-output-markdown" }: { value: unknown; className?: string }) {
  const markdown = workflowOutputMarkdown(value);
  if (!markdown) return null;
  return <article className={className}><ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>{markdown}</ReactMarkdown></article>;
}
