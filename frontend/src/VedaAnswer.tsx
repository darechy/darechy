import type { Root } from 'mdast';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import './chat-presentation.css';

function adaptiveMarkdown() {
  return (tree: Root) => {
    const comparison = tree.children.find(node => {
      if (node.type !== 'table' || node.children.length < 3 || node.children.length > 9) return false;
      const columns = node.children[0].children.length;
      return columns >= 3 && columns <= 4 && node.children.every(row => row.children.length === columns);
    });
    const steps = tree.children.find(node => node.type === 'list' && node.ordered &&
      node.children.length >= 3 && node.children.length <= 8 && node.children.every(item => item.checked == null));
    const block = comparison ?? steps;
    if (block) {
      block.data ??= {};
      block.data.hProperties = { className: [comparison ? 'chat-comparison' : 'chat-steps'] };
    }
    if (comparison?.type === 'table') {
      comparison.children.forEach((row, index) => {
        row.children.forEach((cell, column) => {
          if (index > 0 && column > 0) return;
          cell.data ??= {};
          cell.data.hName = 'th';
          cell.data.hProperties = { scope: index === 0 ? 'col' : 'row' };
        });
      });
    }
  };
}

export default function VedaAnswer({
  text, adaptive = false, be = false,
}: { text: string; adaptive?: boolean; be?: boolean }) {
  return <Markdown skipHtml remarkPlugins={adaptive ? [remarkGfm, adaptiveMarkdown] : [remarkGfm]} components={{
    img: ({ alt }) => <span>{alt}</span>,
    table: ({ children, className }) => {
      const comparison = className === 'chat-comparison';
      return <div className="veda-table" tabIndex={0} role="region"
        aria-label={comparison ? (be ? 'Параўнанне варыянтаў' : 'Сравнение вариантов') : (be ? 'Табліца' : 'Таблица')}>
        <table className={className}>{children}</table>
      </div>;
    },
  }}>{text}</Markdown>;
}
