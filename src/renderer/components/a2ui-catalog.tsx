import { Fragment } from 'react'
import { createComponentImplementation, type ReactCatalogComponent } from '@a2ui/react'
import { Catalog } from '@a2ui/web_core'
import { catalogId, components } from '../a2ui-schema'
import { Button } from './design'

const Card = createComponentImplementation(components.Card, ({ props, buildChild }) => <section className="artifact">
  <h3>{props.title}</h3>
  {props.children.map(child => {
    const id = typeof child === 'string' ? child : child.id
    return <Fragment key={id}>{buildChild(id)}</Fragment>
  })}
</section>)

const Table = createComponentImplementation(components.Table, ({ props }) => props.rows.length > 0 && <table>
  <tbody>{props.rows.map((row, index) => <tr key={index}><th scope="row">{row.label}</th><td className="whitespace-pre-wrap break-all">{row.value}</td></tr>)}</tbody>
</table>)

const TextField = createComponentImplementation(components.TextField, ({ props }) => <label className="a2ui-field">
  {props.label}
  <input maxLength={80} value={props.value ?? ''} onChange={event => props.setValue(event.target.value)} />
</label>)

const Submit = createComponentImplementation(components.Button, ({ props }) => <Button className="outline" type="button" onClick={() => void props.action()}>{props.label}</Button>)

export const chatCatalog = new Catalog<ReactCatalogComponent>(catalogId, '1.0', [Card, Table, TextField, Submit], [])
