import { useEffect, useState } from "react";

type Article = {
  id: number; title: string; body: string; author: string; published: string;
  tags: string[]; minutes: number; has_photo: boolean | 0 | 1; alt: string;
};

export default function News({ lang, articleId }: { lang: string; articleId?: number }) {
  const [articles, setArticles] = useState<Article[]>();
  const [error, setError] = useState(false);
  const be = lang === "be";
  useEffect(() => {
    const request = new AbortController();
    fetch("/api/news", {signal: request.signal})
      .then(response => {
        if (!response.ok) throw new Error();
        return response.json();
      })
      .then(setArticles)
      .catch(() => { if (!request.signal.aborted) setError(true); });
    return () => request.abort();
  }, []);
  const story = articles?.find(article => article.id === articleId);
  const date = (article: Article) => <time dateTime={article.published}>
    {new Date(article.published).toLocaleDateString(be ? "be-BY" : "ru-RU")}
  </time>;
  return <section className="wrap news-feed public-page" aria-labelledby="news-title">
    {articleId !== undefined && <a href="#/news" className="blog-back">{be ? "Усе публікацыі" : "Все публикации"}</a>}
    <header className="page-head">
      <h1 id="news-title" className="page-title">{story?.title ?? "Блог ДаРэчы"}</h1>
      {story && <p className="muted">{story.author} · {date(story)} · {story.minutes} {be ? "хв." : "мин."}</p>}
    </header>
    {!articles?.length && <p role="status">{error
      ? (be ? "Не ўдалося загрузіць публікацыі" : "Не удалось загрузить публикации")
      : articles ? (be ? "Пакуль няма публікацый" : "Пока нет публикаций") : (be ? "Загрузка…" : "Загрузка…")}</p>}
    {articleId !== undefined ? (
      story ? <article>
        {Boolean(story.has_photo) && <img src={`/api/news/${story.id}/photo`} alt={story.alt} />}
        <p className="news-body">{story.body}</p>
        {story.tags.length > 0 && <ul>{story.tags.map(tag => <li key={tag}>{tag}</li>)}</ul>}
      </article> : articles?.length ? <p role="status">{be ? "Публікацыя не знойдзена" : "Публикация не найдена"}</p> : null
    ) : <div className="blog-index">
      {articles?.map(article => <article key={article.id}>
        {Boolean(article.has_photo) && <img loading="lazy" decoding="async" src={`/api/news/${article.id}/photo`} alt={article.alt} />}
        <div>
          <p className="muted">{date(article)} · {article.minutes} {be ? "хв." : "мин."}</p>
          <h2><a href={`#/news/${article.id}`}>{article.title}</a></h2>
          <p className="blog-preview">{article.body.trim().length > 210 ? article.body.trim().slice(0, 210).replace(/\s+\S*$/, '') + '…' : article.body}</p>
        </div>
      </article>)}
    </div>}
  </section>;
}
