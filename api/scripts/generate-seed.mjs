// Gera dados SINTETICOS para a prova de conceito (etapa 0), no volume da producao
// (~580 eventos, ~430 clientes, 6 HDs). Nenhum dado real: o Worker de teste fica
// publico e sem login. Nomes com acento de proposito, para conferir busca e ordenacao.
//
// Uso: node scripts/generate-seed.mjs  ->  .seed/seed.sql
// Variavel opcional POC_PASSWORD: senha do usuario de teste (padrao: "poc-senha-teste").
import { mkdirSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'

let seed = 42
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)
const pick = (list) => list[Math.floor(rand() * list.length)]
const sql = (v) => (v === null || v === undefined ? 'null' : typeof v === 'number' ? String(v) : `'${String(v).replaceAll("'", "''")}'`)
const norm = (s) => (s == null ? null : s.toLowerCase())

const firstNames = ['Ana', 'Ângela', 'João', 'José', 'Júlia', 'Érica', 'Íris', 'Otávio', 'Úrsula', 'Bruno', 'Camila', 'Débora',
  'Fábio', 'Gustavo', 'Helena', 'Igor', 'Lúcia', 'Márcio', 'Natália', 'Patrícia', 'Rafael', 'Sérgio', 'Tânia', 'Vitória',
  'Zélia', 'Álvaro', 'Élton', 'Ônix', 'carla', 'renata']
const lastNames = ['Silva', 'Souza', 'Conceição', 'Araújo', 'Gonçalves', 'Simões', 'Brandão', 'Assunção', 'Ribeiro', 'Lima',
  'Fernandes', 'Magalhães', 'Câmara', 'Vieira', 'Peçanha']
const venueNames = ['Igreja Matriz', 'Espaço Árvore', 'Salão Ébano', 'Chácara Ouro Verde', 'Capela São João', 'Sítio Recanto',
  'Buffet Água Viva', 'Paróquia Santo Antônio', 'Estância Éden', 'Casa de Festas Lírio']

const out = []
const insert = (table, row) =>
  out.push(`insert into ${table} (${Object.keys(row).join(', ')}) values (${Object.values(row).map(sql).join(', ')});`)

const types = ['WEDDING', 'Casamento', 'Ensaio', 'Aniversário', 'Batizado'].map((name) => ({ id: randomUUID(), name }))
types.forEach((t) => insert('tb_event_type', { id: t.id, name: t.name, name_norm: norm(t.name), has_wedding_fields: /wedding|casamento/i.test(t.name) ? 1 : 0 }))

const profTypes = ['Fotógrafo', 'Cinegrafista', 'Assistente'].map((name) => ({ id: randomUUID(), name }))
profTypes.forEach((t) => insert('tb_professional_type', t))
const tags = ['Drone', 'Making-of', 'Edição'].map((name) => ({ id: randomUUID(), name }))
tags.forEach((t) => insert('tb_specialty_tag', t))

const hds = Array.from({ length: 6 }, (_, i) => ({ id: randomUUID(), name: `HD ${String.fromCharCode(70 + i)}${i + 1}` }))
hds.forEach((h) => insert('tb_hd', { id: h.id, name: h.name, name_norm: norm(h.name), capacity_gb: 4000, real_capacity_gb: 3700, used_space_gb: 0, status: 'ACTIVE' }))

const usedNames = new Set()
const customers = []
while (customers.length < 432) {
  const name = `${pick(firstNames)} ${pick(lastNames)}${usedNames.size > 300 ? ` ${customers.length}` : ''}`
  if (usedNames.has(name)) continue
  usedNames.add(name)
  customers.push({ id: randomUUID(), name })
}
customers.forEach((c) => insert('tb_customer', { id: c.id, name: c.name, name_norm: norm(c.name) }))

const venues = Array.from({ length: 80 }, (_, i) => ({ id: randomUUID(), name: `${pick(venueNames)} ${i + 1}` }))
venues.forEach((v) => insert('tb_event_venue', { id: v.id, name: v.name, name_norm: norm(v.name), city: 'Curitiba', state: 'PR' }))

const professionals = Array.from({ length: 60 }, (_, i) => ({ id: randomUUID(), name: `${pick(firstNames)} ${pick(lastNames)} ${i}` }))
professionals.forEach((p) => {
  insert('tb_professional', { id: p.id, name: p.name, professional_type_id: pick(profTypes).id })
  if (rand() < 0.5) insert('tb_professional_specialty', { professional_id: p.id, specialty_tag_id: pick(tags).id })
})

const statuses = ['PENDING', 'DELIVERED', 'ARCHIVED']
for (let i = 0; i < 582; i++) {
  const id = randomUUID()
  const type = rand() < 0.95 ? pick(types) : null
  const year = 2015 + Math.floor(rand() * 12)
  const date = rand() < 0.97 ? `${year}-${String(1 + Math.floor(rand() * 12)).padStart(2, '0')}-${String(1 + Math.floor(rand() * 28)).padStart(2, '0')}` : null
  const code = `${year}-${String(i).padStart(4, '0')}`
  const hd = rand() < 0.9 ? pick(hds) : null
  insert('tb_event', {
    id, event_code: code, event_code_norm: norm(code), event_type_id: type?.id ?? null, name: `Evento ${i}`,
    event_date: date, delivery_status: pick(statuses), hd_id: hd?.id ?? null, size_gb: Math.floor(rand() * 300),
  })
  const evCustomers = new Set([pick(customers).id])
  if (rand() < 0.5) evCustomers.add(pick(customers).id)
  ;[...evCustomers].forEach((cid, idx) => insert('tb_event_customer', { event_id: id, customer_id: cid, contracting: idx === 0 ? 1 : 0 }))
  const evVenues = new Set([pick(venues).id])
  if (rand() < 0.4) evVenues.add(pick(venues).id)
  evVenues.forEach((vid) => insert('tb_event_event_venue', { event_id: id, event_venue_id: vid, role: null }))
  const evProfs = new Set(Array.from({ length: Math.floor(rand() * 4) }, () => pick(professionals).id))
  evProfs.forEach((pid) => insert('tb_event_professional', { event_id: id, professional_id: pid, role_in_event: 'Fotógrafo' }))
}

// Custo 10: o mesmo do BCryptPasswordEncoder padrao do Spring, usado nos hashes de producao.
const password = process.env.POC_PASSWORD ?? 'poc-senha-teste'
insert('tb_app_user', { id: randomUUID(), username: 'poc', password_hash: bcrypt.hashSync(password, 10) })

mkdirSync('.seed', { recursive: true })
writeFileSync('.seed/seed.sql', out.join('\n') + '\n')
console.log(`.seed/seed.sql: ${out.length} inserts`)
