import { Download, FileArchive, FileText } from 'lucide-react'
import type { FilePart } from '../../shared/types.ts'
import { formatSize } from '../lib/attachments.ts'

export function FileLink({ file: f }: { file: FilePart }) {
  const Icon = /\.zip$/i.test(f.name) ? FileArchive : FileText
  return (
    <a className="file-chip" href={f.url} download={f.name} title={`Download ${f.name}`}>
      <Icon size={20} /><span><span className="ellipsis">{f.name}</span><small>{formatSize(f.size)}</small></span>
    </a>
  )
}

/** What the agent made: pictures to look at, everything to download. */
export function MadeFiles({ files }: { files: FilePart[] }) {
  if (!files.length) return null
  return (
    <div className="made-files">
      {files.map((f) => f.picture
        ? (
          <figure key={f.id}>
            <a href={`${f.url}?view=1`} target="_blank" rel="noopener" aria-label={`Open ${f.name}`}><img src={`${f.url}?view=1`} alt={f.name} /></a>
            <figcaption>
              <span className="ellipsis" title={f.name}>{f.name}</span>
              <a className="icon-btn" href={f.url} download={f.name} aria-label={`Download ${f.name}`} title="Download"><Download size={16} /></a>
            </figcaption>
          </figure>
        )
        : <FileLink key={f.id} file={f} />)}
    </div>
  )
}
