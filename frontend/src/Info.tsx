import { useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft } from 'lucide-react'

// A native modal keeps the underlying editor, scrolling and selection intact.
export function Info({
  title,
  trigger,
  children,
  className = 'plain',
}: {
  title: string
  trigger?: ReactNode
  children: ReactNode
  className?: string
}) {
  const opener = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  function close() {
    setOpen(false)
    opener.current?.focus({ preventScroll: true })
  }
  return (
    <>
      <button
        ref={opener}
        aria-label={trigger && typeof trigger !== 'string' ? title : undefined}
        type="button"
        className={className}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {trigger ?? title}
      </button>
      {open &&
        createPortal(
          <dialog
            className="infoView"
            aria-label={title}
            ref={show}
            onCancel={(e) => {
              e.stopPropagation()
              e.preventDefault()
              e.currentTarget.close()
            }}
            onClose={close}
            onKeyDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              if ((e.target as Element).closest('a')) e.currentTarget.close()
            }}
          >
            <div className="line">
              <button type="button" onClick={(e) => e.currentTarget.closest('dialog')?.close()}>
                <ArrowLeft />
                返回
              </button>
              <h2>{title}</h2>
            </div>
            <div className="infoContent">{children}</div>
          </dialog>,
          document.body,
        )}
    </>
  )
}
function show(el: HTMLDialogElement | null) {
  if (el && !el.open) el.showModal()
}
