-- Solo lectura. Deben aparecer cinco filas con OK.
WITH esperado(tabla,campos) AS (
  VALUES
    ('usuarios', 'id telefono_e164 password_hash tipo_cuenta nombre destino_default_id creado_en activo ultimo_acceso_en actualizado_en'),
    ('mesas', 'id creador_id event_id tipo_flujo modo titulo numero_mesa numero_mesa_norm atendio sub_centavos propina_tipo propina_porcentaje propina_centavos total_centavos num_personas division_personalizada monto_pagado_centavos bloqueada estatus version codigo_liberacion creada_en expira_en completada_en cerrada_en'),
    ('mesa_secretos', 'mesa_id organizer_token_hash destino_id creado_en'),
    ('pagos', 'id public_token mesa_id orden etiqueta tipo monto_centavos estatus metodo pey_referencia qr_payload telefono_ultimos4 reenvios_count expira_en creado_en pagado_en metadata renovaciones_count ultimo_reenvio_en ultimo_canal_reenvio'),
    ('webhook_eventos', 'id evento_externo_id pey_referencia payload resultado pago_id recibido_en procesado_en pey_transaccion_id tipo_evento firma_valida error_mensaje monto_centavos')
)
SELECT tabla, coalesce(string_agg(campo, ', ' ORDER BY campo)
  FILTER (WHERE c.column_name IS NULL), 'OK') AS columnas_faltantes
FROM esperado CROSS JOIN LATERAL unnest(string_to_array(campos,' ')) AS x(campo)
LEFT JOIN information_schema.columns c ON c.table_schema='public'
  AND c.table_name=tabla AND c.column_name=campo
GROUP BY tabla ORDER BY tabla;
