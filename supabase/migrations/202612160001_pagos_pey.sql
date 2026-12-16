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
