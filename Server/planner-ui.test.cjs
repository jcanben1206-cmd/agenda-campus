const fs = require('fs');
const vm = require('vm');
const assert = require('node:assert/strict');
const { join } = require('node:path');
const web = join(__dirname, '../Web/dist');
const html = fs.readFileSync(join(web, 'index.html'),'utf8');
class Element {
  style={setProperty(){}};
  getContext(){return null}
  focus(){}
  scrollIntoView(){}
  set value(v) { this._value=String(v); }
  get value() { return this._value; }
  constructor(name, text='') {
    this.name = name;
    this.textContent = text;
    this.value = '';
    this.children = [];
    this.dataset = {};
    this.disabled = false;
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name,value) { this[name] = value; }
  querySelectorAll() { return []; }
  showModal() { this.open = true; }
  close() { this.open = false; }
  reset() {
    for (const id of ['title','course','room','steps']) get('plan-'+id).value='';
    get('plan-weight').value='1';
    get('plan-priority').value='Normal';
  }
  click() { this.onclick(); }
}
const ids = new Map(Array.from(html.matchAll(/ id="([^"]+)"/g), m=>[m[1],new Element(m[1])]));
function get(id) { assert.ok(ids.has(id),id);return ids.get(id); }
for(const view of ['week','task','lesson','grade']) {
  const button = new Element('button');
  button.dataset.view=view;
  get('plan-views').append(button);
}
get('week-start').value='1';
get('calendar').hidden=true;
get('focus-mode').value='25';
const data = new Map();
const localStorage = { getItem:key=>data.get(key)??null,setItem:(key,v)=>data.set(key,v) };
const month = new Date();
month.setDate(1);
const context = { console, get, localStorage, crypto:globalThis.crypto, Blob, Option:Element, window:{addEventListener(){}},
  activeAccount:null, rememberedAccount:null, personalKey:k=>k, queueMicrotask, setTimeout(){},clearTimeout(){}, setInterval,clearInterval,
  nodes:(tag,text)=>new Element(tag,text), isPast:()=>false, confirm:()=>true, alert:msg=>{throw Error(msg)},
  fullDate:new Intl.DateTimeFormat('es'),shortDate:new Intl.DateTimeFormat('es'), render:()=>planner.update([],month) };
vm.createContext(context);
vm.runInContext(html.match(/function dateKey\(date\) \{[^}]+\}/)[0]+fs.readFileSync(join(web, 'planner.js'),'utf8'),context);
const planner = context.createPlanner();
const items=()=>JSON.parse(data.get('agenda-campus-plan-v1')).items;
const submit=()=>get('plan-form').onsubmit({preventDefault(){}});
context.render();
get('new-task').click();
get('plan-title').value='Álgebra';
get('plan-steps').value='Ejercicios\nCorregir';
submit();
assert.equal(items().length,1);
assert.equal(context.render().length,1);
get("plan-views").children[1].click();
const firstRow=()=>get('plan-list').children[0];
const check=firstRow().children[0].children[2].children[0];
check.checked=true;
check.onchange();
assert.equal(items()[0].steps[0].done,true);
firstRow().children[1].click();
assert.equal(items()[0].done,true);
get('plan-filter').value='done';
get('plan-filter').onchange();
firstRow().children[1].click();
assert.equal(items()[0].done,false);
planner.edit(items()[0].id);
get('plan-title').value='Álgebra II';
submit();
assert.ok(items()[0].steps[0].done);
get('new-grade').click();
get('plan-title').value='Final';
get('plan-course').value='Matemáticas';
get('plan-score').value='0';
submit();
assert.equal(items()[1].score,0);
get('new-lesson').click();
get('plan-title').value='Música';
get('plan-end').value='07:00';
submit();
assert.equal(items().length,2);
get('plan-end').value='10:00';
submit();
assert.equal(items().length,3);
assert.ok(context.render().length>=2);
planner.edit(items()[2].id);
get('plan-remove').click();
assert.equal(items().length,2);
get('focus-toggle').click();
get('focus-toggle').click();
get('focus-reset').click();
assert.equal(get('focus-time').textContent,'25:00');
console.log('OK: alta, pasos, completar, reabrir, editar, nota cero, horarios, eliminar y temporizador');
get('plan-views').children[0].click();
assert.equal(get('week-days').children.length,7);
get('week-next').click();
get('week-days').children[2].click();
get('new-task').click();
const day=get('plan-day').value;
assert.ok(day > context.dateKey(new Date()));
get('plan-title').value='Visita';
submit();
assert.equal(items().at(-1).day,day);
get('week-all').click();
assert.equal(get('week-all')['aria-pressed'],'true');
get('week-now').click();
assert.equal(get('week-all')['aria-pressed'],'false');
get('plan-search').value='inexistente';
get('plan-search').oninput();
assert.equal(get('plan-list').children[0].children[0].textContent,'Sin coincidencias');
console.log('OK: días, semana, fecha de alta, lista semanal, hoy y búsqueda');
context.document={querySelector:()=>({click(){}})};
context.studyTasks=[];
const exam={id:'e1',kind:'exam',date:context.shiftedDay(new Date(),16),course:'Historia',title:'Época moderna'};
context.render=()=>planner.update([exam],month);
context.render();
planner.review(exam);
get('review-form').onsubmit({preventDefault(){}});
assert.equal(items().filter(x=>x.source?.startsWith('exam:')).length,4);
planner.review(exam);
assert.equal(get('review-submit').disabled,true);
get('review-close').click();
get('undo-action').click();
assert.equal(items().filter(x=>x.source?.startsWith('exam:')).length,0);
const assignment={...exam,assignmentId:'113',kind:'moodle'};
planner.prepare(assignment);
submit();
assert.equal(items().at(-1).steps.length,3);
planner.prepare(assignment);
submit();
assert.equal(items().filter(x=>x.source==='moodle:113').length,1);
get('find-any').click();
get('finder-input').value='moderna epoca';
get('finder-input').oninput();
assert.equal(get('finder-results').children.length,2);
get('finder-close').click();
planner.recordGrade(exam);
assert.equal(get('plan-course').value,'Historia');
get('plan-score').value='6';
submit();
get('goal-target').checkValidity=get('goal-weight').checkValidity=()=>true;
get('plan-list').children[0].children[1].click();
assert.match(get('goal-result').textContent,/10/);
const remoteDay=context.shiftedDay(new Date(), 3);
remoteDay.setHours(9,30,0,0);
context.studyTasks=[{...assignment,date:remoteDay,state:'pending'}];
get('plan-views').children[1].click();
const linked=items().find(row=>row.source==='moodle:113');
planner.edit(linked.id);
get('plan-note').value='Ensayo';
submit();
const adjust=get('plan-list').children.flatMap(row=>row.children).find(button=>button.textContent==='Ajustar al plazo');
assert.ok(adjust);
adjust.click();
const adjusted=items().find(row=>row.id===linked.id);
assert.equal(adjusted.day,context.dateKey(remoteDay));
assert.equal(adjusted.time,'09:30');
assert.equal(adjusted.note,'Ensayo');
assert.deepEqual(adjusted.steps,linked.steps);
console.log('OK: ajuste de plazo sin perder los apuntes ni los pasos.');
get('new-lesson').click();
get('plan-title').value='Taller';
for (const label of get('lesson-days').children) label.children[0].checked=false;
submit();
assert.match(get('plan-error').textContent,/al menos/);
for (const i of [0,2,4]) get('lesson-days').children[i].children[0].checked=true;
submit();
assert.deepEqual(items().filter(x=>x.title==='Taller').map(x=>x.weekday),[1,3,5]);
get('undo-action').click();
assert.equal(items().filter(x=>x.title==='Taller').length,0);
console.log('OK: alta de clases en bloque y deshacer.');
const key='agenda-campus-plan-v1:focus';
data.set(key,JSON.stringify({...JSON.parse(data.get(key)),deadline:Date.now()-1}));
context.createPlanner().update([],month);
assert.match(get('focus-stats').textContent,/25 de/);
console.log('OK: repasos, deshacer, preparar, deduplicar, buscador, simulador de notas y reanudar sesión.');
