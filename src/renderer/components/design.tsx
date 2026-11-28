import { Button } from '@base-ui/react/button'
import { Dialog } from '@base-ui/react/dialog'
import { Switch } from '@base-ui/react/switch'
import { Tabs } from '@base-ui/react/tabs'
import { X } from 'lucide-react'
import type { ReactNode } from 'react'

export { Button }

export function Toggle({ label, checked, onChange }: { label: string; checked?: boolean; onChange?: (value: boolean) => void }) {
  return <Switch.Root className="toggle" aria-label={label} checked={checked} onCheckedChange={onChange}><Switch.Thumb /></Switch.Root>
}

export function Filters({ items, value, onChange, label }: { items: string[]; value: string; onChange: (value: string) => void; label: string }) {
  return <Tabs.Root value={value} onValueChange={onChange}><Tabs.List className="filters" aria-label={label}>
    {items.map(item => <Tabs.Tab key={item} value={item}>{item}</Tabs.Tab>)}
  </Tabs.List></Tabs.Root>
}

export function Modal({ title, description, onClose, children }: { title: string; description?: string; onClose: () => void; children: ReactNode }) {
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Backdrop className="backdrop" />
      <Dialog.Popup className="modal">
        <Dialog.Close className="icon-button close" aria-label="Close"><X size={18} /></Dialog.Close>
        <Dialog.Title>{title}</Dialog.Title>
        {description && <Dialog.Description>{description}</Dialog.Description>}
        {children}
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
}

export function Heading({ title, description }: { title: string; description: string }) {
  return <header className="heading"><h1>{title}</h1><p>{description}</p></header>
}

export function Meter({ value }: { value: number }) {
  return <progress max={100} value={value} aria-label="Progress" />
}
