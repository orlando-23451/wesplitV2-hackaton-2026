-- ============================================================================
-- WeSplit - Esquema v2 para Supabase (PostgreSQL + RLS + RPC)
-- ============================================================================
-- Tablas:
--   1. usuarios         -> Cuentas autenticadas por teléfono E.164 + hash scrypt
--   2. mesas            -> Cuentas de flujo 'evento' o 'restaurante'
--   3. mesa_secretos    -> Credenciales y datos privados por mesa (nunca públicos)
--   4. pagos            -> Divisiones individuales asociadas a cada mesa y Pey
--   5. webhook_eventos  -> Bitácora idempotente de eventos recibidos de Pey
-- ============================================================================

-- ============================================================================
-- 1. Tabla `usuarios`
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.usuarios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  telefono_e164 text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  tipo_cuenta text NOT NULL DEFAULT 'GRUPO' CHECK (tipo_cuenta IN ('COMERCIO', 'GRUPO')),
  nombre text,
  destino_default_id text,
  creado_en timestamptz NOT NULL DEFAULT now(),
  activo boolean NOT NULL DEFAULT true,
  ultimo_acceso_en timestamptz,
  actualizado_en timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.actualizar_fecha_usuario()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.actualizado_en = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_actualizar_usuario ON public.usuarios;
CREATE TRIGGER trg_actualizar_usuario
  BEFORE UPDATE ON public.usuarios
  FOR EACH ROW EXECUTE FUNCTION public.actualizar_fecha_usuario();

-- ============================================================================
-- 2. Tabla `mesas`
-- ============================================================================
-- Instalaciones nuevas. No modifica tablas existentes ni requiere generar_event_id().

CREATE TABLE IF NOT EXISTS public.mesas (
  id uuid primary key default gen_random_uuid(),

  creador_id uuid not null references public.usuarios(id),

  event_id text not null unique default replace(gen_random_uuid()::text, '-', ''),

  tipo_flujo text not null default 'GRUPO'
    check (tipo_flujo in ('COMERCIO', 'GRUPO')),
  modo text not null default 'DIVIDIDA'
    check (modo in ('SOLO', 'DIVIDIDA')),

  titulo text,
  numero_mesa text,
  numero_mesa_norm text generated always as (
    case
      when numero_mesa is null then null
      when ltrim(numero_mesa, '0') = '' then '0'
      else ltrim(numero_mesa, '0')
    end
  ) stored,
  atendio text,

  sub_centavos bigint not null check (sub_centavos between 1 and 1000000000),

  propina_tipo text not null default 'NINGUNA'
    check (propina_tipo in ('PORCENTAJE', 'LIBRE', 'NINGUNA')),
  propina_porcentaje smallint check (propina_porcentaje between 0 and 100),
  propina_centavos bigint not null default 0 check (propina_centavos between 0 and 1000000000),
  total_centavos bigint generated always as (sub_centavos + propina_centavos) stored,

  num_personas smallint not null default 1 check (num_personas between 1 and 50),
  division_personalizada boolean not null default false,

  monto_pagado_centavos bigint not null default 0,
  bloqueada boolean not null default false,
  estatus text not null default 'ACTIVA'
    check (estatus in ('ACTIVA', 'PARCIAL', 'COMPLETADA', 'CANCELADA')),
  version integer not null default 1 check (version >= 1),

  codigo_liberacion text unique,

  creada_en timestamptz not null default now(),
  expira_en timestamptz not null default now() + interval '24 hours',
  completada_en timestamptz,
  cerrada_en timestamptz,

  constraint datos_segun_flujo check (
    (tipo_flujo = 'COMERCIO' and numero_mesa is not null and numero_mesa ~ '^[0-9]+$')
    or (tipo_flujo = 'GRUPO')
  ),
  constraint propina_coherente check (
    (propina_tipo = 'PORCENTAJE' and propina_porcentaje is not null)
    or (propina_tipo in ('LIBRE', 'NINGUNA') and propina_porcentaje is null)
  ),
  constraint modo_coherente check (
    (modo = 'SOLO' and num_personas = 1)
    or (modo = 'DIVIDIDA' and num_personas >= 1)
  ),
  constraint pagado_dentro_del_total check (monto_pagado_centavos between 0 and total_centavos),
  constraint bloqueo_coherente check (monto_pagado_centavos = 0 or bloqueada = true),
  constraint expira_despues_de_crear check (expira_en > creada_en),
  constraint completada_requiere_fecha check ((estatus = 'COMPLETADA') = (completada_en is not null)),
  constraint completada_requiere_codigo check ((estatus = 'COMPLETADA') = (codigo_liberacion is not null))
);

CREATE INDEX IF NOT EXISTS idx_mesas_creador_flujo on public.mesas (creador_id, tipo_flujo, creada_en desc);
CREATE INDEX IF NOT EXISTS idx_mesas_historial_numero on public.mesas (creador_id, numero_mesa_norm, creada_en desc)
  where tipo_flujo = 'COMERCIO';
-- ============================================================================
-- 3. Tabla `mesa_secretos`
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.mesa_secretos (
  mesa_id uuid PRIMARY KEY REFERENCES public.mesas(id) ON DELETE CASCADE,
  organizer_token_hash text CHECK (organizer_token_hash IS NULL OR organizer_token_hash ~ '^[0-9a-f]{64}$'),
  destino_id text,
  creado_en timestamptz NOT NULL DEFAULT now()
);

-- ============================================================================
-- 4. Tabla `pagos`
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.pagos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  public_token text NOT NULL UNIQUE DEFAULT replace(gen_random_uuid()::text,'-',''),
  mesa_id uuid NOT NULL REFERENCES public.mesas(id) ON DELETE RESTRICT,
  orden smallint NOT NULL DEFAULT 1 CHECK (orden BETWEEN 1 AND 50),
  etiqueta text NOT NULL DEFAULT 'Pago único',
  tipo text NOT NULL CHECK (tipo IN ('UNICO','CUOTA','ORGANIZADOR','RESTANTE','PERSONALIZADO')),
  monto_centavos bigint NOT NULL CHECK (monto_centavos BETWEEN 1 AND 1000000000),
  estatus text NOT NULL DEFAULT 'PENDING' CHECK (estatus IN ('PENDING','PAID','EXPIRED','SUPERSEDED')),
  metodo text NOT NULL DEFAULT 'QR' CHECK (metodo IN ('PUSH','QR','MANUAL')),
  pey_referencia text UNIQUE,
  qr_payload text,
  telefono_ultimos4 text CHECK (telefono_ultimos4 ~ '^[0-9]{4}$'),
  reenvios_count smallint NOT NULL DEFAULT 0 CHECK (reenvios_count>=0),
  expira_en timestamptz NOT NULL DEFAULT now()+interval '15 minutes',
  creado_en timestamptz NOT NULL DEFAULT now(),
  pagado_en timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}',
  renovaciones_count integer NOT NULL DEFAULT 0 CHECK (renovaciones_count>=0),
  ultimo_reenvio_en timestamptz,
  ultimo_canal_reenvio text,
  CHECK (expira_en>creado_en),
  CHECK ((estatus='PAID')=(pagado_en IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_pagos_mesa_orden ON public.pagos(mesa_id,orden);
CREATE INDEX IF NOT EXISTS idx_pagos_mesa_estatus ON public.pagos(mesa_id,estatus);

CREATE TABLE IF NOT EXISTS public.webhook_eventos (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  evento_externo_id text UNIQUE,
  pey_referencia text,
  payload jsonb NOT NULL,
  resultado text NOT NULL DEFAULT 'RECIBIDO' CHECK (resultado IN ('RECIBIDO','PROCESADO','DUPLICADO','IGNORADO','ERROR')),
  pago_id uuid REFERENCES public.pagos(id) ON DELETE RESTRICT,
  recibido_en timestamptz NOT NULL DEFAULT now(),
  procesado_en timestamptz CHECK (procesado_en>=recibido_en),
  pey_transaccion_id text,
  tipo_evento text,
  firma_valida boolean,
  error_mensaje text,
  monto_centavos bigint CHECK (monto_centavos>=0)
);
CREATE INDEX IF NOT EXISTS idx_webhook_eventos_pago_id ON public.webhook_eventos(pago_id);
CREATE INDEX IF NOT EXISTS idx_webhook_eventos_pey_ref ON public.webhook_eventos(pey_referencia);
CREATE INDEX IF NOT EXISTS idx_webhook_transaccion ON public.webhook_eventos(pey_transaccion_id);
CREATE INDEX IF NOT EXISTS idx_webhook_resultado ON public.webhook_eventos(resultado);
ALTER TABLE public.usuarios ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mesas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mesa_secretos ENABLE ROW LEVEL SECURITY;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.mesas,public.mesa_secretos,public.usuarios TO service_role;

-- Referencia local de las funciones del equipo. No ejecutar sobre la base existente.
-- ============================================================================
-- RPC 1: Configurar propina/division y generar los cobros (pagos) de una mesa
-- Reemplaza pagos PENDING anteriores marcandolos como 'SUPERSEDED'
-- ============================================================================
create or replace function public.configurar_y_generar_pagos(
  p_event_id text,
  p_modo text,
  p_propina_tipo text default 'NINGUNA',
  p_propina_porcentaje smallint default null,
  p_propina_centavos bigint default 0,
  p_division_personalizada boolean default false,
  p_pagos jsonb default '[]'::jsonb
)
returns setof public.pagos
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mesa public.mesas%rowtype;
  v_propina_porcentaje smallint;
  v_propina_centavos bigint;
  v_total_nuevo bigint;
  v_num_personas smallint;
  v_suma_pagos bigint;
  v_hay_cero boolean;
begin
  -- 1. Buscamos la mesa y la bloqueamos durante esta transaccion (FOR UPDATE)
  select *
    into v_mesa
    from public.mesas
   where event_id = p_event_id
     for update;

  if not found then
    raise exception 'No se encontro la cuenta con event_id: %', p_event_id;
  end if;

  -- 2. Candados de estado: no se puede reconfigurar si ya fue pagada, cancelada o bloqueada
  if v_mesa.estatus in ('COMPLETADA', 'CANCELADA') then
    raise exception 'La cuenta ya esta % y no se puede modificar.', v_mesa.estatus;
  end if;

  if v_mesa.bloqueada then
    raise exception 'La cuenta ya tiene pagos confirmados y esta bloqueada para edicion.';
  end if;

  -- 3. Validamos el arreglo JSON de pagos que mando el frontend
  if jsonb_typeof(p_pagos) <> 'array' or jsonb_array_length(p_pagos) < 1 or jsonb_array_length(p_pagos) > 50 then
    raise exception 'Debes enviar entre 1 y 50 cobros en p_pagos.';
  end if;

  v_num_personas := jsonb_array_length(p_pagos)::smallint;

  if p_modo = 'SOLO' and v_num_personas <> 1 then
    raise exception 'En modo SOLO debe existir exactamente 1 cobro.';
  end if;

  -- 4. Calculamos la propina en el servidor (nunca confiamos solo en el calculo del navegador)
  if p_propina_tipo = 'PORCENTAJE' then
    if p_propina_porcentaje is null or p_propina_porcentaje not between 0 and 100 then
      raise exception 'Propina por porcentaje invalida.';
    end if;
    v_propina_porcentaje := p_propina_porcentaje;
    v_propina_centavos := round(v_mesa.sub_centavos * p_propina_porcentaje / 100.0)::bigint;
  elsif p_propina_tipo = 'LIBRE' then
    v_propina_porcentaje := null;
    v_propina_centavos := coalesce(p_propina_centavos, 0);
  else
    v_propina_porcentaje := null;
    v_propina_centavos := 0;
  end if;

  v_total_nuevo := v_mesa.sub_centavos + v_propina_centavos;

  -- 5. Validamos que todos los cobros sean > 0 y que su suma cuadre EXACTO al centavo
  select
    coalesce(sum((item->>'monto_centavos')::bigint), 0),
    coalesce(bool_or((item->>'monto_centavos')::bigint <= 0), true)
    into v_suma_pagos, v_hay_cero
    from jsonb_array_elements(p_pagos) as item;

  if v_hay_cero then
    raise exception 'Todos los cobros deben tener un monto mayor a cero.';
  end if;

  if v_suma_pagos <> v_total_nuevo then
    raise exception 'La suma de los cobros (% centavos) no coincide con el total de la cuenta (% centavos).',
      v_suma_pagos, v_total_nuevo;
  end if;

  -- 6. Actualizamos la configuracion en mesas
  update public.mesas
     set modo = p_modo,
         propina_tipo = p_propina_tipo,
         propina_porcentaje = v_propina_porcentaje,
         propina_centavos = v_propina_centavos,
         num_personas = v_num_personas,
         division_personalizada = p_division_personalizada
   where id = v_mesa.id;

  -- 7. Los pagos PENDING viejos NO se borran: pasan a SUPERSEDED para mantener auditoria
  update public.pagos
     set estatus = 'SUPERSEDED'
   where mesa_id = v_mesa.id
     and estatus = 'PENDING';

  -- 8. Insertamos el nuevo lote de cobros respetando el orden (1, 2, 3...)
  insert into public.pagos (
    mesa_id,
    orden,
    etiqueta,
    tipo,
    monto_centavos,
    metodo,
    telefono_ultimos4
  )
  select
    v_mesa.id,
    idx::smallint,
    coalesce(
      nullif(trim(item->>'etiqueta'), ''),
      case when p_modo = 'SOLO' then 'Pago único' else 'Persona ' || idx end
    ),
    coalesce(
      nullif(trim(item->>'tipo'), ''),
      case
        when p_modo = 'SOLO' then 'UNICO'
        when p_division_personalizada then 'PERSONALIZADO'
        else 'CUOTA'
      end
    ),
    (item->>'monto_centavos')::bigint,
    coalesce(nullif(trim(item->>'metodo'), ''), 'QR'),
    nullif(trim(item->>'telefono_ultimos4'), '')
  from jsonb_array_elements(p_pagos) with ordinality as t(item, idx);

  -- 9. Devolvemos los nuevos pagos ya creados con sus public_token listos para pintar los QRs
  return query
    select *
      from public.pagos
     where mesa_id = v_mesa.id
       and estatus = 'PENDING'
     order by orden;
end;
$$;


-- ============================================================================
-- RPC 2: Marcar un pago como PAID o regresarlo a PENDING (si fue MANUAL)
-- Dispara automaticamente el Trigger 2 para actualizar mesas
-- ============================================================================
create or replace function public.marcar_pago_estatus(
  p_pago_id uuid,
  p_pagado boolean,
  p_metodo text default 'MANUAL',
  p_pey_referencia text default null
)
returns public.pagos
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pago public.pagos%rowtype;
begin
  select *
    into v_pago
    from public.pagos
   where id = p_pago_id
     for update;

  if not found then
    raise exception 'No se encontro el pago %', p_pago_id;
  end if;

  if v_pago.estatus in ('EXPIRED', 'SUPERSEDED') then
    raise exception 'No se puede modificar un pago con estatus %.', v_pago.estatus;
  end if;

  if p_pagado then
    -- Idempotencia: si ya estaba pagado, lo devolvemos sin error
    if v_pago.estatus = 'PAID' then
      return v_pago;
    end if;

    update public.pagos
       set estatus = 'PAID',
           pagado_en = now(),
           metodo = coalesce(p_metodo, metodo),
           pey_referencia = coalesce(p_pey_referencia, pey_referencia)
     where id = p_pago_id
     returning * into v_pago;
  else
    -- Regla de seguridad financiera: no dejar desmarcar pagos liquidados por Pey/CoDi
    if v_pago.estatus = 'PAID' and v_pago.metodo <> 'MANUAL' then
      raise exception 'Solo se pueden desmarcar cobros confirmados de forma MANUAL.';
    end if;

    update public.pagos
       set estatus = 'PENDING',
           pagado_en = null
     where id = p_pago_id
     returning * into v_pago;
  end if;

  return v_pago;
end;
$$;


-- ============================================================================
-- RPC 3: Consulta publica segura al abrir un QR (mesa completa o pago individual)
-- Reemplaza leer ?centavos= desde la URL y protege mesa_secretos/usuarios
-- ============================================================================
create or replace function public.obtener_cuenta_publica(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_mesa public.mesas%rowtype;
  v_pago public.pagos%rowtype;
  v_pagos jsonb;
begin
  -- Caso 1: El token corresponde a una mesa completa (/cobro/:event_id)
  select * into v_mesa from public.mesas where event_id = p_token;

  if found then
    select coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', id,
          'public_token', public_token,
          'orden', orden,
          'etiqueta', etiqueta,
          'tipo', tipo,
          'monto_centavos', monto_centavos,
          'estatus', estatus,
          'metodo', metodo,
          'qr_payload', qr_payload,
          'telefono_ultimos4', telefono_ultimos4,
          'pagado_en', pagado_en
        ) order by orden
      ),
      '[]'::jsonb
    )
    into v_pagos
    from public.pagos
    where mesa_id = v_mesa.id
      and estatus in ('PENDING', 'PAID');

    return jsonb_build_object(
      'vista', 'CUENTA',
      'mesa', jsonb_build_object(
        'event_id', v_mesa.event_id,
        'tipo_flujo', v_mesa.tipo_flujo,
        'titulo', v_mesa.titulo,
        'numero_mesa', v_mesa.numero_mesa,
        'atendio', v_mesa.atendio,
        'modo', v_mesa.modo,
        'sub_centavos', v_mesa.sub_centavos,
        'propina_tipo', v_mesa.propina_tipo,
        'propina_porcentaje', v_mesa.propina_porcentaje,
        'propina_centavos', v_mesa.propina_centavos,
        'total_centavos', v_mesa.total_centavos,
        'num_personas', v_mesa.num_personas,
        'division_personalizada', v_mesa.division_personalizada,
        'monto_pagado_centavos', v_mesa.monto_pagado_centavos,
        'bloqueada', v_mesa.bloqueada,
        'estatus', v_mesa.estatus,
        'codigo_liberacion', v_mesa.codigo_liberacion
      ),
      'pagos', v_pagos
    );
  end if;

  -- Caso 2: El token corresponde a un pago individual (/cobro/:public_token o /evento/cobro/:public_token)
  select * into v_pago from public.pagos where public_token = p_token;

  if found then
    select * into v_mesa from public.mesas where id = v_pago.mesa_id;
    return jsonb_build_object(
      'vista', 'INDIVIDUAL',
      'mesa', jsonb_build_object(
        'tipo_flujo', v_mesa.tipo_flujo,
        'titulo', v_mesa.titulo,
        'numero_mesa', v_mesa.numero_mesa,
        'atendio', v_mesa.atendio
      ),
      'pago', jsonb_build_object(
        'id', v_pago.id,
        'public_token', v_pago.public_token,
        'etiqueta', v_pago.etiqueta,
        'monto_centavos', v_pago.monto_centavos,
        'estatus', v_pago.estatus,
        'metodo', v_pago.metodo,
        'qr_payload', v_pago.qr_payload,
        'expira_en', v_pago.expira_en,
        'pagado_en', v_pago.pagado_en
      )
    );
  end if;

  return null;
end;
$$;
-- Réplica para instalación local de los dos triggers existentes en Supabase.
CREATE OR REPLACE FUNCTION public.proteger_mesa_bloqueada()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.bloqueada AND (
    NEW.sub_centavos,NEW.propina_tipo,NEW.propina_porcentaje,NEW.propina_centavos,
    NEW.modo,NEW.num_personas,NEW.division_personalizada
  ) IS DISTINCT FROM (
    OLD.sub_centavos,OLD.propina_tipo,OLD.propina_porcentaje,OLD.propina_centavos,
    OLD.modo,OLD.num_personas,OLD.division_personalizada
  ) THEN
    RAISE EXCEPTION 'La cuenta ya tiene pagos confirmados y está bloqueada para edición.';
  END IF;
  NEW.version := OLD.version+1;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER trg_mesas_proteger_bloqueada BEFORE UPDATE ON public.mesas
FOR EACH ROW EXECUTE FUNCTION public.proteger_mesa_bloqueada();

CREATE OR REPLACE FUNCTION public.sync_mesa_desde_pagos()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=public AS $$
DECLARE
  m public.mesas%ROWTYPE;
  v bigint;
BEGIN
  SELECT * INTO m FROM public.mesas WHERE id=coalesce(NEW.mesa_id,OLD.mesa_id) FOR UPDATE;
  IF NOT FOUND OR m.estatus='CANCELADA' THEN RETURN NULL; END IF;
  SELECT coalesce(sum(monto_centavos),0) INTO v FROM public.pagos WHERE mesa_id=m.id AND estatus='PAID';
  IF v>m.total_centavos THEN RAISE EXCEPTION 'Los pagos superan el total'; END IF;
  UPDATE public.mesas SET monto_pagado_centavos=v, bloqueada=v>0,
    estatus=CASE WHEN v=0 THEN 'ACTIVA' WHEN v<m.total_centavos THEN 'PARCIAL' ELSE 'COMPLETADA' END,
    completada_en=CASE WHEN v=m.total_centavos THEN coalesce(m.completada_en,now()) END,
    codigo_liberacion=CASE WHEN v=m.total_centavos THEN coalesce(m.codigo_liberacion,'WS-'||upper(left(gen_random_uuid()::text,8))) END
    WHERE id=m.id;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER trg_pagos_sync_mesa AFTER INSERT OR UPDATE OF estatus,monto_centavos OR DELETE ON public.pagos
FOR EACH ROW EXECUTE FUNCTION public.sync_mesa_desde_pagos();

REVOKE ALL ON FUNCTION public.configurar_y_generar_pagos(text,text,text,smallint,bigint,boolean,jsonb),
  public.marcar_pago_estatus(uuid,boolean,text,text),public.obtener_cuenta_publica(text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.configurar_y_generar_pagos(text,text,text,smallint,bigint,boolean,jsonb),
  public.marcar_pago_estatus(uuid,boolean,text,text),public.obtener_cuenta_publica(text) TO service_role;
ALTER TABLE public.pagos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_eventos ENABLE ROW LEVEL SECURITY;
GRANT SELECT,INSERT,UPDATE ON public.pagos,public.webhook_eventos TO service_role;

-- WeSplit | Integración PEY para la base existente. Ejecutar completo en SQL Editor.
-- No sustituye las tres RPC del equipo, sus triggers, políticas ni publicaciones.
BEGIN;
DO $$
DECLARE
  firma text;
BEGIN
  FOREACH firma IN ARRAY ARRAY[
    'public.configurar_y_generar_pagos(text,text,text,smallint,bigint,boolean,jsonb)',
    'public.marcar_pago_estatus(uuid,boolean,text,text)',
    'public.obtener_cuenta_publica(text)'
  ] LOOP
    IF to_regprocedure(firma) IS NULL THEN
      RAISE EXCEPTION 'Falta la función requerida %', firma;
    END IF;
    IF NOT has_function_privilege('service_role',firma,'EXECUTE')
       OR has_function_privilege('anon',firma,'EXECUTE')
       OR has_function_privilege('authenticated',firma,'EXECUTE') THEN
      RAISE EXCEPTION 'Revisar permisos de % antes de integrar PEY', firma;
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.mesas'::regclass
      AND tgname='trg_mesas_proteger_bloqueada' AND tgenabled IN ('O','A')
      AND tgfoid=to_regprocedure('public.proteger_mesa_bloqueada()'))
    OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='public.pagos'::regclass
      AND tgname='trg_pagos_sync_mesa' AND tgenabled IN ('O','A')
      AND tgfoid=to_regprocedure('public.sync_mesa_desde_pagos()')) THEN
    RAISE EXCEPTION 'Se requieren los dos triggers activos de protección y sincronización';
  END IF;
  -- Validar columnas sin consultar datos personales ni cambiar registros.
  PERFORM metadata, renovaciones_count, ultimo_reenvio_en, ultimo_canal_reenvio,
    public_token, pey_referencia, qr_payload, telefono_ultimos4, expira_en, pagado_en
    FROM public.pagos WHERE false;
  PERFORM evento_externo_id, pey_transaccion_id, tipo_evento, firma_valida, error_mensaje,
    monto_centavos, resultado, procesado_en FROM public.webhook_eventos WHERE false;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_webhook_transaccion_procesada
  ON public.webhook_eventos(pey_transaccion_id)
  WHERE pey_transaccion_id IS NOT NULL AND resultado='PROCESADO';

CREATE OR REPLACE FUNCTION public.confirmar_pago_webhook(p_evento text, p_payload jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  qr text := nullif(trim(p_payload->>'codiQrId'),'');
  tx text := nullif(trim(p_payload->>'transactionId'),'');
  tipo text := p_payload->>'type';
  centavos numeric;
  fecha timestamptz;
  evento public.webhook_eventos%ROWTYPE;
  pago public.pagos%ROWTYPE;
  mesa public.mesas%ROWTYPE;
  saldo bigint;
  estado text := 'RECIBIDO';
  detalle text;
BEGIN
  IF nullif(trim(p_evento),'') IS NULL THEN RAISE EXCEPTION 'Falta webhook-id'; END IF;
  INSERT INTO public.webhook_eventos(evento_externo_id,pey_referencia,pey_transaccion_id,tipo_evento,payload,firma_valida)
    VALUES(p_evento,qr,tx,tipo,p_payload,true)
    ON CONFLICT (evento_externo_id) DO NOTHING;
  SELECT * INTO STRICT evento FROM public.webhook_eventos WHERE evento_externo_id=p_evento FOR UPDATE;
  IF evento.payload IS DISTINCT FROM p_payload THEN RAISE EXCEPTION 'Evento inconsistente'; END IF;
  IF evento.resultado NOT IN ('RECIBIDO','ERROR') THEN
    RETURN jsonb_build_object('resultado',evento.resultado,'repetido',true);
  END IF;
  IF tipo IS DISTINCT FROM 'codi.qr.payment_received' THEN
    estado := 'IGNORADO';
  ELSIF qr IS NULL OR tx IS NULL OR jsonb_typeof(p_payload->'amount') IS DISTINCT FROM 'number'
    OR jsonb_typeof(p_payload->'datePaid') IS DISTINCT FROM 'number'
    OR NOT (p_payload->>'datePaid' ~ '^[0-9]{1,11}$') THEN
    estado := 'ERROR'; detalle := 'Faltan datos de la transacción';
  ELSE
    centavos := (p_payload->>'amount')::numeric * 100;
    fecha := to_timestamp((p_payload->>'datePaid')::bigint);
    -- Serializa distintos webhook-id correspondientes a la misma transacción.
    PERFORM pg_advisory_xact_lock(hashtextextended(tx,0));
    -- Mismo orden de bloqueo que configurar_y_generar_pagos: mesa antes de pago.
    SELECT m.* INTO mesa FROM public.mesas m JOIN public.pagos p ON p.mesa_id=m.id
      WHERE p.pey_referencia=qr FOR UPDATE OF m;
    SELECT * INTO pago FROM public.pagos WHERE pey_referencia=qr AND mesa_id=mesa.id FOR UPDATE;
    IF NOT FOUND THEN
      estado := 'ERROR'; detalle := 'QR no encontrado';
    ELSIF EXISTS(SELECT 1 FROM public.webhook_eventos WHERE pey_transaccion_id=tx AND resultado='PROCESADO') THEN
      estado := 'DUPLICADO';
    ELSIF centavos <> pago.monto_centavos THEN
      estado := 'ERROR'; detalle := 'Importe distinto al esperado';
    ELSIF pago.estatus <> 'PENDING' OR pago.metodo <> 'QR' OR fecha > pago.expira_en THEN
      estado := 'ERROR'; detalle := 'Conciliar pago adicional, sustituido o vencido';
    ELSE
      saldo := mesa.monto_pagado_centavos + pago.monto_centavos;
      IF mesa.estatus NOT IN ('ACTIVA','PARCIAL') OR mesa.cerrada_en IS NOT NULL OR saldo > mesa.total_centavos THEN
        estado := 'ERROR'; detalle := 'Conciliar cuenta cerrada o excedente';
      ELSE
        -- El trigger es el único escritor del saldo, estado, bloqueo y folio.
        PERFORM public.marcar_pago_estatus(pago.id,true,'QR',qr);
        -- La RPC usa now(). Mantener datePaid sin redisparar UPDATE OF estatus,monto_centavos.
        UPDATE public.pagos SET pagado_en=fecha WHERE id=pago.id;
        IF NOT EXISTS (SELECT 1 FROM public.mesas WHERE id=mesa.id AND monto_pagado_centavos=saldo
                       AND bloqueada AND version=mesa.version+1) THEN
          RAISE EXCEPTION 'Los triggers no sincronizaron la cuenta exactamente una vez';
        END IF;
        estado := 'PROCESADO';
      END IF;
    END IF;
  END IF;
  UPDATE public.webhook_eventos SET resultado=estado, error_mensaje=detalle,
    monto_centavos=CASE WHEN centavos BETWEEN 0 AND 9223372036854775807 AND centavos=trunc(centavos) THEN centavos::bigint END,
    pago_id=pago.id, procesado_en=clock_timestamp() WHERE id=evento.id;
  RETURN jsonb_build_object('resultado',estado,'reintentar',coalesce(detalle='QR no encontrado',false));
END;
$$;

-- Renovación atómica. El token anterior y el IDC quedan disponibles para conciliación.
CREATE OR REPLACE FUNCTION public.renovar_qr_pey(p_id uuid,p_qr text,p_cadena text,p_expira timestamptz,p_modo text)
RETURNS public.pagos LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  anterior public.pagos%ROWTYPE;
  nuevo public.pagos%ROWTYPE;
BEGIN
  PERFORM 1 FROM public.mesas m JOIN public.pagos p ON p.mesa_id=m.id
    WHERE p.id=p_id AND m.estatus IN ('ACTIVA','PARCIAL') AND m.cerrada_en IS NULL AND m.expira_en>now()
    FOR UPDATE OF m;
  IF NOT FOUND THEN RAISE EXCEPTION 'Mesa no disponible'; END IF;
  SELECT * INTO STRICT anterior FROM public.pagos WHERE id=p_id FOR UPDATE;
  IF anterior.estatus NOT IN ('EXPIRED','PENDING') OR anterior.expira_en>now() OR anterior.metodo<>'QR' THEN
    RAISE EXCEPTION 'Pago no renovable';
  END IF;
  UPDATE public.pagos SET estatus='SUPERSEDED' WHERE id=p_id;
  INSERT INTO public.pagos(mesa_id,orden,etiqueta,tipo,monto_centavos,pey_referencia,qr_payload,
    telefono_ultimos4,expira_en,renovaciones_count,metadata)
  VALUES(anterior.mesa_id,anterior.orden,anterior.etiqueta,anterior.tipo,anterior.monto_centavos,p_qr,p_cadena,
    anterior.telefono_ultimos4,p_expira,anterior.renovaciones_count+1,
    anterior.metadata || jsonb_build_object('reemplaza',p_id,'modo',p_modo)) RETURNING * INTO nuevo;
  RETURN nuevo;
END $$;

REVOKE ALL ON FUNCTION public.confirmar_pago_webhook(text,jsonb), public.renovar_qr_pey(uuid,text,text,timestamptz,text)
  FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.confirmar_pago_webhook(text,jsonb), public.renovar_qr_pey(uuid,text,text,timestamptz,text)
  TO service_role;

-- La RPC original controla el cálculo de propina y sustituye los PENDING.
-- El adaptador añade los datos de PEY a cada fila por su orden, en la misma transacción.
CREATE OR REPLACE FUNCTION public.configurar_cobros_pey(
  p_mesa uuid,p_version integer,p_datos jsonb,p_pagos jsonb
) RETURNS SETOF public.pagos LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  cuenta public.mesas%ROWTYPE;
  creado public.pagos%ROWTYPE;
  datos jsonb;
  cantidad integer := 0;
BEGIN
  SELECT * INTO STRICT cuenta FROM public.mesas WHERE id=p_mesa FOR UPDATE;
  IF cuenta.estatus <> 'ACTIVA' OR cuenta.bloqueada OR cuenta.cerrada_en IS NOT NULL
    OR cuenta.expira_en<=now() OR cuenta.version IS DISTINCT FROM p_version THEN
    RAISE EXCEPTION 'La cuenta cambió, venció o ya no admite cambios';
  END IF;
  IF jsonb_typeof(p_pagos) IS DISTINCT FROM 'array' OR jsonb_array_length(p_pagos) NOT BETWEEN 1 AND 50 THEN
    RAISE EXCEPTION 'Número de pagos inválido';
  END IF;
  FOR creado IN SELECT * FROM public.configurar_y_generar_pagos(
    cuenta.event_id, p_datos->>'modo', p_datos->>'propina_tipo',
    (p_datos->>'propina_porcentaje')::smallint, (p_datos->>'propina_centavos')::bigint,
    (p_datos->>'division_personalizada')::boolean, p_pagos
  ) ORDER BY orden LOOP
    cantidad := cantidad+1;
    datos := p_pagos->(cantidad-1);
    IF creado.orden <> cantidad OR creado.mesa_id <> p_mesa OR creado.metodo <> 'QR'
      OR creado.monto_centavos IS DISTINCT FROM (datos->>'monto_centavos')::bigint
      OR nullif(trim(datos->>'pey_referencia'),'') IS NULL
      OR nullif(trim(datos->>'qr_payload'),'') IS NULL
      OR (datos->>'expira_en')::timestamptz <= now() THEN
      RAISE EXCEPTION 'Datos QR inválidos en la posición %',cantidad;
    END IF;
    UPDATE public.pagos SET pey_referencia=datos->>'pey_referencia',
      qr_payload=datos->>'qr_payload', expira_en=(datos->>'expira_en')::timestamptz,
      metadata=coalesce(datos->'metadata','{}'::jsonb)
      WHERE id=creado.id RETURNING * INTO STRICT creado;
    RETURN NEXT creado;
  END LOOP;
  IF cantidad<>jsonb_array_length(p_pagos) THEN RAISE EXCEPTION 'Lote incompleto'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.configurar_cobros_pey(uuid,integer,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.configurar_cobros_pey(uuid,integer,jsonb,jsonb) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;

-- El editor debe mostrar tres filas OK. No se crean cobros de prueba.
SELECT firma, CASE WHEN has_function_privilege('service_role',firma,'EXECUTE')
  AND NOT has_function_privilege('anon',firma,'EXECUTE')
  AND NOT has_function_privilege('authenticated',firma,'EXECUTE') THEN 'OK' ELSE 'REVISAR' END AS estado
FROM unnest(ARRAY['public.confirmar_pago_webhook(text,jsonb)',
  'public.renovar_qr_pey(uuid,text,text,timestamptz,text)',
  'public.configurar_cobros_pey(uuid,integer,jsonb,jsonb)']) AS firmas(firma);
