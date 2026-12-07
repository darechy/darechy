import { useId } from 'react';

import type { ChatOption, ChatPresentation } from './api';
import { Icon } from './icons';
import './chat-presentation.css';

type Props = {
  presentation: ChatPresentation;
  be: boolean;
  checked: number[];
  onCheck: (index: number) => void;
  onOption: (option: ChatOption) => void;
  actionsDisabled: boolean;
};

const serviceUrl = (id: string) => `#/service/${encodeURIComponent(id)}`;

export default function ChatPresentation({
  presentation, be, checked, onCheck, onOption, actionsDisabled,
}: Props) {
  const heading = useId();

  if (presentation.kind === 'options') {
    const clarify = presentation.intent === 'clarify';
    return <>
      <p className="msg-text">{presentation.intro}</p>
      <ul className={`chat-options${clarify ? ' chat-options-clarify' : ''}`}>
        {presentation.options.map(option => <li key={option.service_id}>
          {clarify
            ? <button type="button" className="chat-choice" aria-disabled={actionsDisabled} onClick={() => onOption(option)}>
                {option.title}<Icon name="arrow" size={16} />
              </button>
            : <>
                <a className="chat-option-link" href={serviceUrl(option.service_id)}>
                  <Icon name="doc" size={18} /><span>{option.title}</span><Icon name="external" size={15} />
                </a>
                <div className="chat-option-actions">
                  {option.plan_question && <button type="button" className="chat-choice" aria-disabled={actionsDisabled}
                    aria-label={option.plan_question}
                    onClick={() => onOption({ ...option, question: option.plan_question ?? option.question })}>
                    План<Icon name="arrow" size={15} />
                  </button>}
                  <button type="button" className="chat-choice" aria-disabled={actionsDisabled}
                    aria-label={option.question} onClick={() => onOption(option)}>
                    {be ? 'Дакументы' : 'Документы'}<Icon name="arrow" size={15} />
                  </button>
                </div>
              </>}
        </li>)}
      </ul>
    </>;
  }

  const { items, title, authority, cost, service_id } = presentation;
  const plan = presentation.kind === 'plan' ? presentation : null;
  const previewSize = plan ? 2 : 5;
  const count = items.filter((_, index) => checked.includes(index)).length;
  const checklistLabel = be ? 'Спіс дакументаў' : 'Список документов';
  const progressLabel = be ? `Адзначана ${count} з ${items.length}` : `Отмечено ${count} из ${items.length}`;
  const rows = items.map((item, index) => <li key={index}>
    <label>
      <input type="checkbox" checked={checked.includes(index)} onChange={() => onCheck(index)} />
      <span>{item}</span>
    </label>
  </li>);

  const documents = <>
    <ul className="chat-checklist-items">{rows.slice(0, previewSize)}</ul>
    {rows.length > previewSize && <details className="chat-checklist-more">
      <summary>
        {be ? 'Астатнія дакументы' : 'Остальные документы'} <span>{rows.length - previewSize}</span>
      </summary>
      <ul className="chat-checklist-items">{rows.slice(previewSize)}</ul>
    </details>}
  </>;

  return <section className={`chat-checklist${plan ? ' chat-plan' : ''}`} aria-labelledby={heading}>
    <header className="chat-checklist-head">
      <div className="chat-checklist-title">
        <span className="chat-checklist-icon"><Icon name="list" size={21} /></span>
        <div>
          <h3 id={heading}>{plan ? (be ? 'План дзеянняў' : 'План действий') : checklistLabel}</h3>
          <p>{title}</p>
        </div>
      </div>
      {rows.length > 0 && <div className="chat-checklist-progress">
        <span>{progressLabel}</span>
        <progress value={count} max={items.length} aria-label={checklistLabel} />
      </div>}
    </header>
    {plan ? <ol className="chat-plan-steps">
      {rows.length > 0 && <li>
        <h4>{be ? 'Падрыхтуйце дакументы' : 'Подготовьте документы'}</h4>
        <div className="chat-plan-documents">{documents}</div>
      </li>}
      {authority && <li>
        <h4>{be ? 'Падайце дакументы' : 'Подайте документы'}</h4>
        <p>{authority}</p>
        {cost && <p><strong>{be ? 'Кошт' : 'Стоимость'}</strong> · {cost}</p>}
      </li>}
      {plan.deadline && <li>
        <h4>{be ? 'Праверце тэрміны' : 'Проверьте сроки'}</h4>
        <p>{plan.deadline}</p>
      </li>}
    </ol> : documents}
    <footer className="chat-checklist-footer">
      {((!plan && authority) || (cost && (!plan || !authority))) && <dl className="chat-checklist-facts">
        {!plan && authority && <div>
          <dt><Icon name="house" size={16} /> {be ? 'Куды звяртацца' : 'Куда обращаться'}</dt>
          <dd>{authority}</dd>
        </div>}
        {cost && <div>
          <dt><Icon name="card" size={16} /> {be ? 'Кошт' : 'Стоимость'}</dt>
          <dd>{cost}</dd>
        </div>}
      </dl>}
      <a className="chat-checklist-link" href={serviceUrl(service_id)}>
        {be ? 'Адкрыць паслугу' : 'Открыть услугу'}<Icon name="arrow" size={17} />
      </a>
    </footer>
  </section>;
}
