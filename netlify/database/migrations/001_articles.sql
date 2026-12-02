-- Articles received from GrandRanker (see netlify/functions/articles-webhook.mjs).
-- Keyed on external_id (GrandRanker's article id). slug is unique for URLs.

CREATE TABLE IF NOT EXISTS articles (
  external_id      text UNIQUE NOT NULL,
  title            text,
  slug             text UNIQUE,
  content_html     text,
  content_markdown text,
  meta_title       text,
  meta_description text,
  subtitle         text,
  category         text,
  author_name      text,
  image_url        text,
  read_time        text,
  word_count       integer,
  tags             json,
  faqs             json,
  json_ld_schema   json,
  language_code    text,
  published_at     timestamp,
  updated_at       timestamp DEFAULT now()
);
