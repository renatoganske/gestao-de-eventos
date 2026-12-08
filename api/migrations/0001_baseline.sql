-- Schema inicial do D1 (plano em docs/plano-reescrita-typescript.md): equivalente ao estado
-- final das migrations Flyway V1 a V8 do backend Java, convertido para SQLite.
--
-- Conversao de tipos:
--   uuid          -> TEXT, gerado pela aplicacao (crypto.randomUUID)
--   date          -> TEXT 'AAAA-MM-DD' (a ordem alfabetica coincide com a cronologica)
--   boolean       -> INTEGER 0/1
--   bigint/float  -> INTEGER / REAL
--   varchar(255)  -> TEXT (o tamanho passa a ser validado pela API)
--
-- Colunas *_norm: o lower() e o LIKE do SQLite so tratam letras sem acento ("JOAO" acha
-- "joao", mas "JOÃO" nao acha "joão"). A API grava aqui o valor em minusculas (Unicode),
-- e a busca usa esta coluna, mantendo o comportamento do Postgres.
--
-- Colunas *_sort: o mesmo valor, tambem sem acento, usado so para ordenar ("Álvaro" fica
-- junto de "Alberto", e nao depois do "z"; decidido em 2026-12-08). A API preenche as duas.
--
-- O D1 aplica as chaves estrangeiras por padrao: excluir um registro em uso falha, e a
-- API traduz isso para 409, como hoje.

create table tb_event_type (
    id text not null primary key,
    name text not null,
    name_norm text not null,
    name_sort text not null,
    has_wedding_fields integer not null default 0,
    constraint uk_event_type_name unique (name)
);

create table tb_professional_type (
    id text not null primary key,
    name text not null,
    constraint uk_professional_type_name unique (name)
);

create table tb_specialty_tag (
    id text not null primary key,
    name text not null,
    constraint uk_specialty_tag_name unique (name)
);

create table tb_customer (
    id text not null primary key,
    name text not null,
    name_norm text not null,
    name_sort text not null,
    contact text,
    address text,
    notes text
);

create table tb_hd (
    id text not null primary key,
    name text not null,
    name_norm text not null,
    name_sort text not null,
    capacity_gb integer,
    real_capacity_gb integer,
    used_space_gb integer,
    physical_location text,
    serial_number text,
    acquisition_date text,
    status text
);

create table tb_event_venue (
    id text not null primary key,
    name text not null,
    name_norm text not null,
    name_sort text not null,
    address text,
    city text,
    state text,
    type text
);

create table tb_professional (
    id text not null primary key,
    name text not null,
    professional_type_id text references tb_professional_type (id),
    contact text,
    other_info text
);

create table tb_professional_specialty (
    professional_id text not null references tb_professional (id),
    specialty_tag_id text not null references tb_specialty_tag (id),
    primary key (professional_id, specialty_tag_id)
);

create table tb_event (
    id text not null primary key,
    event_code text,
    event_code_norm text,
    event_code_sort text,
    event_type_id text references tb_event_type (id),
    name text not null,
    event_date text,
    daytime_wedding integer,
    outdoor_wedding integer,
    guest_count integer,
    description text,
    amount real,
    size_gb integer,
    delivery_status text,
    hd_id text references tb_hd (id)
);

create table tb_event_customer (
    event_id text not null references tb_event (id),
    customer_id text not null references tb_customer (id),
    contracting integer not null default 0,
    primary key (event_id, customer_id)
);

create table tb_event_event_venue (
    event_id text not null references tb_event (id),
    event_venue_id text not null references tb_event_venue (id),
    role text,
    primary key (event_id, event_venue_id)
);

create table tb_event_professional (
    event_id text not null references tb_event (id),
    professional_id text not null references tb_professional (id),
    role_in_event text,
    primary key (event_id, professional_id)
);

create table tb_app_user (
    id text not null primary key,
    username text not null,
    password_hash text not null,
    constraint uk_app_user_username unique (username)
);

-- No maximo um contratante por evento (ADR-0025).
create unique index uk_event_customer_contracting
    on tb_event_customer (event_id)
    where contracting = 1;

-- Indices para o custo do plano Free do D1, que cobra pelas linhas examinadas.
-- As chaves primarias das tabelas de vinculo ja comecam por event_id; estes cobrem o
-- outro lado (filtros e contagens por cliente, local, profissional) e as colunas de
-- tb_event usadas em filtro e ordenacao.
create index idx_event_customer_customer on tb_event_customer (customer_id);
create index idx_event_event_venue_venue on tb_event_event_venue (event_venue_id);
create index idx_event_professional_professional on tb_event_professional (professional_id);
create index idx_professional_specialty_tag on tb_professional_specialty (specialty_tag_id);
create index idx_event_date on tb_event (event_date);
create index idx_event_hd on tb_event (hd_id);
create index idx_event_type on tb_event (event_type_id);
create index idx_event_delivery_status on tb_event (delivery_status);
