import { CircleUser, LockKeyhole, Palette, Plug, Sparkles } from 'lucide-react'
import type { ModelSettings } from '../../shared/ipc'
import { ChatExtensionsForm } from './chat-extensions'
import { GoogleConnection } from './google-connection'
import { CredentialVault } from './credential-vault'
import { ModelSettingsForm } from './model-settings'
import { settings } from '../workspace-options'
import { Button, Heading, Toggle } from './design'
import { Appearance, ProfileFields, type BuildProps } from './setup'

const icons = [CircleUser, Sparkles, Plug, Palette, LockKeyhole]

export function Settings({ section, onSection, buildProps, dark, setDark, models, onSaveModels }: { section: number; onSection: (index: number) => void; buildProps: BuildProps; dark: boolean; setDark: (value: boolean) => void; models: ModelSettings; onSaveModels: (models: ModelSettings) => void }) {
  return <div className="page settings">
    <Heading title="Settings" description="Shape how your workspace, agents, and tools work together." />
    <div className="settings-layout">
      <nav aria-label="Settings sections">{settings.map(([title, description], i) => {
        const Icon = icons[i]
        return <Button className="settings-link row" aria-current={section === i ? 'true' : undefined} key={title} onClick={() => onSection(i)}><Icon /><span><strong>{title}</strong><small>{description}</small></span></Button>
      })}</nav>
      <section className="settings-content">
        {section === 1 ? <>
          <Heading title="Agent & models" description="Choose models for chat and background tasks." />
          <ModelSettingsForm models={models} onSave={onSaveModels} />
          <ChatExtensionsForm />
        </> : <>
          <Heading title={settings[section][0]} description={settings[section][1]} />
          {section === 2 && <GoogleConnection />}
          {section !== 2 && <div className="card">
            {section === 0 && <ProfileFields {...buildProps} />}
            {section === 3 && <><div className="spread setting-row">Dark appearance <Toggle label="Dark appearance" checked={dark} onChange={setDark} /></div><Appearance {...buildProps} /></>}
            {section === 4 && <CredentialVault />}
          </div>}
        </>}
      </section>
    </div>
  </div>
}
