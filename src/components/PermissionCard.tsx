import { Check, CircleHelp, Clock, ShieldAlert, X } from 'lucide-react'
import { useId, useState } from 'react'
import type { PermissionPart, PermissionReply, Question } from '../../shared/types.ts'
import { toolLabel } from '../lib/tools.ts'
import type { Reply } from './MessageView.tsx'
import { ToolInput } from './ToolInput.tsx'
import { ToolGlyph } from './ToolRow.tsx'

interface Answer { labels: string[]; other: string; useOther: boolean }
const EMPTY: Answer = { labels: [], other: '', useOther: false }

const answerText = (a: Answer) => [...a.labels, ...(a.useOther && a.other.trim() ? [a.other.trim()] : [])].join(', ')

function QuestionField({ question: q, answer, onChange, disabled }: {
  question: Question; answer: Answer; onChange: (a: Answer) => void; disabled: boolean
}) {
  const id = useId()
  const multi = q.multiSelect ?? false
  const toggle = (label: string) => {
    const on = answer.labels.includes(label)
    if (multi) onChange({ ...answer, labels: on ? answer.labels.filter((l) => l !== label) : [...answer.labels, label] })
    else onChange({ ...answer, labels: [label], useOther: false })
  }
  return (
    <fieldset className="question" disabled={disabled}>
      <legend>{q.header && <span className="tag">{q.header}</span>} {q.question}</legend>
      {multi && <p className="hint">Choose as many as you like.</p>}
      {q.options.map((o) => (
        <label key={o.label} className="option">
          <input type={multi ? 'checkbox' : 'radio'} name={id} checked={answer.labels.includes(o.label)} onChange={() => toggle(o.label)} />
          <span><strong>{o.label}</strong>{o.description && <small>{o.description}</small>}</span>
        </label>
      ))}
      <div className="option other">
        <input
          type={multi ? 'checkbox' : 'radio'} name={id} checked={answer.useOther} aria-label="Other answer"
          onChange={(e) => onChange({ ...answer, useOther: e.target.checked, labels: multi ? answer.labels : [] })}
        />
        <input
          type="text" className="field" value={answer.other} placeholder="Other: write your own answer" aria-label="Your own answer"
          onChange={(e) => onChange({ other: e.target.value, useOther: e.target.value !== '', labels: multi ? answer.labels : [] })}
        />
      </div>
    </fieldset>
  )
}

export function PermissionCard({ part, onReply }: { part: PermissionPart; onReply: Reply }) {
  const [sent, setSent] = useState(false)
  const [answers, setAnswers] = useState<Answer[]>(() => (part.questions ?? []).map(() => EMPTY))
  const questions = part.questions?.length ? part.questions : null

  if (part.status !== 'pending') {
    const Icon = part.status === 'allowed' ? Check : part.status === 'denied' ? X : Clock
    const text = questions
      ? { allowed: 'You answered', denied: 'You skipped the question', expired: 'Question no longer open' }[part.status]
      : { allowed: 'You allowed', denied: "You didn't allow", expired: 'Request no longer open' }[part.status]
    const chosen = questions && part.status === 'allowed' ? answers.map(answerText).filter(Boolean).join(' · ') : ''
    return (
      <p className={`answered ${part.status}`}>
        <Icon size={15} /> <span>{text}</span>
        <span className="ellipsis" title={part.title}>{chosen || (questions ? questions[0].question : part.title || toolLabel(part.toolName))}</span>
      </p>
    )
  }

  const answer = async (reply: PermissionReply) => {
    setSent(true)
    if (!(await onReply(part.id, reply))) setSent(false)
  }

  if (questions) {
    const complete = answers.every((a) => answerText(a) !== '')
    return (
      <form
        className="card" aria-label="The agent has a question"
        onSubmit={(e) => {
          e.preventDefault()
          if (complete) void answer({ decision: 'allow', answers: Object.fromEntries(questions.map((q, i) => [q.question, answerText(answers[i])])) })
        }}
      >
        <div className="card-head"><CircleHelp size={18} /> <strong>{questions.length > 1 ? 'The agent has some questions' : 'The agent has a question'}</strong></div>
        {questions.map((q, i) => (
          <QuestionField key={i} question={q} answer={answers[i]} disabled={sent} onChange={(a) => setAnswers(answers.with(i, a))} />
        ))}
        <div className="card-actions">
          <button className="btn primary" disabled={sent || !complete}>Submit</button>
          <button type="button" className="btn" disabled={sent} onClick={() => answer({ decision: 'deny' })}>Skip</button>
        </div>
      </form>
    )
  }

  return (
    <div className="card permission" role="group" aria-label="The agent asks for your permission">
      <div className="card-head"><ShieldAlert size={18} /> <strong>The agent asks for your permission</strong></div>
      <p className="card-what"><ToolGlyph name={part.toolName} /> <strong>{toolLabel(part.toolName)}</strong></p>
      <div className="card-detail">
        {(part.input === undefined || part.input === null) && <p>{part.title}</p>}
        <ToolInput input={part.input} />
      </div>
      <div className="card-actions">
        <button className="btn primary" disabled={sent} onClick={() => answer({ decision: 'allow' })}>Allow</button>
        {part.canAlways && <button className="btn" disabled={sent} title="Don't ask again for this kind of action" onClick={() => answer({ decision: 'always' })}>Always allow</button>}
        <button className="btn" disabled={sent} onClick={() => answer({ decision: 'deny' })}>Deny</button>
      </div>
    </div>
  )
}
