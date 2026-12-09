# Notas de investigación

## Primera llamada (flux-2-flex, 1024x1024)
- Flujo: POST → devuelve id + polling_url → GET en bucle hasta "Ready".
- Tardó ~5 s (10 consultas a 0,5 s).
- Coste: 5 créditos (0,05 $). El POST devuelve el coste al momento → el SDK puede exponerlo.
- La polling_url es regional (us7) → hay que usar la que devuelve la API, no construirla.
- La API reescribe el prompt automáticamente (result.prompt ≠ mi prompt).
- La URL de la imagen caduca a los ~10 min → el SDK podría ofrecer un helper para descargarla.
- Campos progress/details/preview existen aunque vengan a null → investigar cuándo se rellenan.

## Fricciones encontradas
- El quickstart elige por defecto el modelo de vídeo (el más caro).
- El ejemplo oficial de TypeScript ocupa 55 líneas y no hay SDK de TypeScript.
- Los ejemplos no tienen tiempo máximo de espera (posible bucle infinito).
- Solo distinguen Pending/Ready: ¿qué otros estados existen?