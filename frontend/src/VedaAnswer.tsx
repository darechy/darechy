import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export default function VedaAnswer({ text }: { text: string }) {
  return <Markdown skipHtml remarkPlugins={[remarkGfm]} components={{
    img: ({ alt }) => <span>{alt}</span>,
    table: ({ children }) => <div className="veda-table"><table>{children}</table></div>,
  }}>{text}</Markdown>;
}
