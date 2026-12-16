-- Solo lectura. Deben aparecer seis filas con OK.
WITH funciones(firma) AS (VALUES
 ('public.confirmar_pago_webhook(text,jsonb)'),
 ('public.renovar_qr_pey(uuid,text,text,timestamptz,text)'),
 ('public.configurar_cobros_pey(uuid,integer,jsonb,jsonb)'),
 ('public.configurar_y_generar_pagos(text,text,text,smallint,bigint,boolean,jsonb)'),
 ('public.marcar_pago_estatus(uuid,boolean,text,text)'),
 ('public.obtener_cuenta_publica(text)')
)
SELECT firma AS comprobacion, CASE WHEN
 has_function_privilege('service_role',to_regprocedure(firma),'EXECUTE')
 AND NOT has_function_privilege('anon',to_regprocedure(firma),'EXECUTE')
 AND NOT has_function_privilege('authenticated',to_regprocedure(firma),'EXECUTE')
 THEN 'OK' ELSE 'REVISAR' END AS estado FROM funciones;
