import { registerHooks } from 'node:module'

// Only external DSH ports and independent AG integrations are synthetic.
// The gateway implementation and route/stream admission code are the real module.
export async function loadGateway() {
  const url = new URL('../../runtime/ag-ui/gateway.mjs', import.meta.url).href
  const modules = {
    './images.mjs': `export function imageTool(ctx) { ctx.fixture.images++; return {refresh(){},valid:async()=>true} }`,
    './tools.mjs': `export function toolManager(ctx, links, english, notes, paused) { ctx.fixture.discovery={links,paused}; return {request:async action=>({action}),dispose(){},workflows(){}} }`,
    './import-session.mjs': `export async function importSession(ctx, workspace, source, items) {ctx.fixture.imports.push({workspace,source,items});return {imported:true}}`,
    './fork-save.mjs': `export function forkSaves(ctx) {return {observe:(session,event)=>ctx.fixture.observed.push({session,event}),confirm:async()=>({confirmed:true})}}`,
    '@deepseek-ai/dsh-llm': `export const isAgentLoopRequest=options=>options.fixtureAgentLoop===true`
  }
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL === url && Object.hasOwn(modules, specifier))
      return {url:'data:text/javascript,'+encodeURIComponent(modules[specifier]),shortCircuit:true}
    return next(specifier,context)
  }})
  try {return await import(url)} finally {hooks.deregister()}
}

export function context() {
  const handlers = new Map(), effects=[], records=new Map(), sessions=new Map()
  const ctx = {
    fixture:{images:0,imports:[],observed:[]},
    sessions:{get:id=>sessions.get(id)},
    piAiProviders:{register(provider,profile) {
      records.set(provider,profile)
      const off=()=>records.delete(provider)
      off.replace=profile=>records.set(provider,profile)
      return off
    }},
    agentDefaultModel:{selectAccountDefault:selection=>{ctx.fixture.default=selection}},
    on(name,fn) {if(!handlers.has(name))handlers.set(name,[]);handlers.get(name).push(fn);return ()=>{}},
    emit(){}, effect(fn){const off=fn();if(off)effects.push(off)}
  }
  return {ctx,handlers,records,sessions,dispose:()=>effects.reverse().forEach(fn=>fn())}
}
export const group = (overrides={}) => ({provider:'ag-1',name:'Fixture',revision:'terms-1',models:[{id:'model-a',context:32768,maxOutput:8192}],...overrides})
