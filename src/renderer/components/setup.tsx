import { useState } from 'react'
import { Radio } from '@base-ui/react/radio'
import { RadioGroup } from '@base-ui/react/radio-group'
import { ArrowRight, Check, Flag, Plug, ShieldCheck, Sparkles } from 'lucide-react'
import octopusLogo from '../octopus-logo.png'
import { banners } from '../workspace-options'
import { Button, Heading } from './design'
import { GoogleConnection } from './google-connection'

export interface Build {
  name: string
  role: string
  workspace: string
  agent: string
  quest: string
  agentClass: string
  color: string
  photo: string
}

export interface BuildProps {
  build: Build
  update: (patch: Partial<Build>) => void
}

const roles = ['Product', 'Engineering', 'Design', 'Founder']
const steps = ['Your profile', 'Agent setup', 'Connect tools', 'Make it yours']
const titles = ['Create your player profile.', 'Choose your agent’s class.', 'Connect Google Workspace.', 'Choose your banner color.']
const descriptions = ['Every great run starts with knowing who’s at the table.', 'Pick the kind of teammate you want in your party. You can tune its traits next.', 'Connect your Google account to use Google Workspace tools.', 'Pick an accent for buttons and highlights across your workspace.']
const notes = ['Your character sheet starts here.', 'Every class has a strength.', 'Only equip what you need.', 'Your banner marks the workspace.']
const guidance = ['Set your name and role. Your agent setup stays yours to change.', 'Scout finds the clues. Sage connects the story. Tactician plans the next move.', 'Connected tools become part of your agent’s kit. You can unequip them any time.', 'This color appears on actions, selections, and agent moments.']
const classes = ['Scout', 'Sage', 'Tactician']

export function ProfileFields({ build, update }: BuildProps) {
  return <>
    <div className="profile-fields"><label className="field">Player name<input value={build.name} onChange={event => update({ name: event.target.value })} /></label><label className="photo row"><span className="avatar">{build.photo ? <img src={build.photo} alt="" /> : initials(build.name)}</span><span><strong>Add a profile photo</strong><small>Optional · change it anytime</small></span><input type="file" accept="image/*" aria-label="Add a profile photo" onChange={event => {
      const file = event.target.files?.[0]
      if (!file) return
      if (build.photo) URL.revokeObjectURL(build.photo)
      update({ photo: URL.createObjectURL(file) })
    }} /></label></div>
    <div className="field">Your role in the party<RadioGroup aria-label="Your role in the party" className="row choices" value={build.role} onValueChange={role => update({ role })}>{roles.map(role => <Radio.Root key={role} className="outline" value={role}>{role}</Radio.Root>)}</RadioGroup></div>
    <label className="field">Name your home base<input value={build.workspace} onChange={event => update({ workspace: event.target.value })} /><small>Your own private hub for every run.</small></label>
  </>
}

export function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase()
}

export function Appearance({ build, update }: BuildProps) {
  const [custom, setCustom] = useState(build.color)
  return <>
    <div className="eyebrow">Choose a banner color</div>
    <RadioGroup className="swatches" aria-label="Banner color" value={build.color} onValueChange={color => { update({ color }); setCustom(color) }}>{banners.map(([name, color]) => <Radio.Root className="swatch" key={color} value={color} style={{ background: color + '18' }}><span style={{ background: color }} />{name}</Radio.Root>)}</RadioGroup>
    <label className="field">Or forge a custom color<input value={custom} maxLength={7} pattern="#[0-9A-Fa-f]{6}" onChange={event => {
      const value = event.target.value
      setCustom(value)
      if (/^#[\da-f]{6}$/i.test(value)) update({ color: value })
    }} /></label>
    <div className="summary spread"><div><div className="eyebrow">Live build preview</div><strong>Your action accent</strong><small>The banner color becomes your action accent.</small></div><span className="primary preview" style={{ background: build.color }}>Begin your first quest <ArrowRight size={14} /></span></div>
  </>
}

function AgentFields({ build, update }: BuildProps) {
  return <>
    <label className="field">Agent name · your companion<input value={build.agent} onChange={event => update({ agent: event.target.value })} /></label>
    <label className="field">Its quest · what it should accomplish<textarea value={build.quest} onChange={event => update({ quest: event.target.value })} /></label>
    <div className="field">Choose a class<RadioGroup aria-label="Agent class" className="class-choices" value={build.agentClass} onValueChange={agentClass => update({ agentClass })}>{classes.map((name, i) => <Radio.Root className="outline row" key={name} value={name}><Radio.Indicator><Check size={13} /></Radio.Indicator><strong>{name}</strong><small>{['Seeks signals, sources, and hidden details', 'Connects research into a clear recommendation', 'Plans practical next steps and keeps momentum'][i]}</small></Radio.Root>)}</RadioGroup></div>
  </>
}

export function Setup({ step, onStep, onExit, ...props }: BuildProps & { step: number; onStep: (step: number) => void; onExit: () => void }) {
  const [guide, setGuide] = useState(false)
  return <main className="setup" style={{ '--step': ['#B75536', '#7356A1', '#287D70', '#A66E13'][step] } as React.CSSProperties}>
    <div className="topbar spread"><div className="row"><img className="logo" src={octopusLogo} alt="" /><div><strong>OpenAssistant / CHARACTER SETUP</strong><small>PRIVATE · ON THIS DEVICE</small></div></div><Button className="outline" onClick={onExit}>Save &amp; exit</Button></div>
    <div className="setup-layout">
      <aside className="setup-sidebar"><div className="spread eyebrow">Character sheet <span>Step 0{step + 1}</span></div>
        {steps.map((label, i) => <Button key={label} className="setup-step row" data-active={step === i} onClick={() => onStep(i)}><span>{i < step ? '✓' : '○'}</span>{label}</Button>)}
        <p className="setup-time">About 3 minutes</p><div className="step-note"><strong>Your workspace, your rules</strong><small>You can change every choice later in Settings.</small></div>
      </aside>
      <section className="setup-main">
        <div className="eyebrow">{['Player profile', 'Choose a class', 'Google Workspace', 'Choose a banner'][step]}</div>
        <Heading title={titles[step]} description={descriptions[step]} />
        {step === 0 && <><ProfileFields {...props} /><div className="step-note row"><ShieldCheck /> Your profile is your player record. It stays private on this device.</div></>}
        {step === 1 && <AgentFields {...props} />}
        {step === 2 && <GoogleConnection />}
        {step === 3 && <Appearance {...props} />}
        <footer><div className="spread"><Button className="outline" disabled={step === 0} onClick={() => onStep(step - 1)}>← Back</Button><Button className="primary" onClick={step === 3 ? onExit : () => onStep(step + 1)}>{step === 3 ? 'Finish setup' : 'Continue'} <ArrowRight /></Button></div><small>You can skip this step and come back anytime.</small></footer>
      </section>
      <aside className="field-guide step-note"><div className="eyebrow">Field notes</div><h3>{notes[step]}</h3><p>{guidance[step]}</p><div className="guide-banner">{step === 2 ? <Plug /> : step === 3 ? <Flag /> : <Sparkles />}</div><strong>Need a hand?</strong><Button className="guide-link" onClick={() => setGuide(!guide)}>Read the field guide</Button>{guide && <p>{descriptions[step]}</p>}
      </aside>
    </div>
  </main>
}
