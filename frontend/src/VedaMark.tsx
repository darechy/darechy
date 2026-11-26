import markSvg from '../public/veda-logo.svg?raw';

const flightVectors = [
  { x: 151, y: 136, dx: -260, dy: -230 },
  { x: 211, y: 173, dx: 385, dy: -48 },
  { x: 107, y: 173, dx: -390, dy: -38 },
];
const flightDust = flightVectors.map(({ x, y, dx, dy }) =>
  Array.from({ length: 62 }, (_, i) => {
    const fraction = (i + 1) / 63;
    const distance = fraction ** 1.55;
    const spread = Math.sin(i * 2.39) * (4 + distance * 32) * (0.6 + (i % 5) * 0.12);
    const cx = Math.round(x + dx * distance + spread * 0.4);
    const cy = Math.round(y + dy * distance + spread);
    const bright = i % 7 === 0;
    const alpha = ((1 - distance) * (bright ? 0.85 : 0.18 + (i % 4) * 0.10)).toFixed(2);
    const radius = bright ? 2.7 : 0.7 + (i % 5) * 0.29;
    const glint = bright ? ` class="veda-dust-glint" style="animation-delay:-${i * 0.09}s"` : '';
    return `<circle cx="${cx}" cy="${cy}" r="${radius}" fill-opacity="${alpha}"${glint}/>`;
  }).join(''),
);

// Only the flight wrappers change. The shipped paths and overlap masks stay intact.
const assemblySvg = markSvg
  .replace(/<\?xml[^?]*\?>/, '')
  .replace('<g clip-path="url(#clip0_3_207)">', '<g>')
  .replace(/<g mask="url\((#[^)]+)\)">([\s\S]*?)<\/g>/g, (() => {
    let index = 0;
    return (_match: string, mask: string, shapes: string) => {
      const i = index++;
      return `<g data-veda-piece="">
        <g data-veda-trail="" fill="#b5c5ff">${flightDust[i]}</g>
        <g class="veda-piece-contour" mask="url(${mask})">${shapes}</g>
      </g>`;
    };
  })());

export default function VedaMark({ assembly = false }: { assembly?: boolean }) {
  return <div className={`veda-mark${assembly ? ' veda-assembly' : ''}`} aria-hidden="true">
    {assembly ? <span className="veda-assembly-glass"><span className="veda-mark-light" /></span> : <span className="veda-mark-light" />}
    {assembly
      ? <span className="veda-assembly-art" dangerouslySetInnerHTML={{ __html: assemblySvg }} />
      : <img src="/veda-logo.svg" alt="" width="64" height="64" />}
  </div>;
}
