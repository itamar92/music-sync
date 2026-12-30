-- Row count and a content checksum for every table, so the copy can be
-- compared against the source. Run with psql -X -At.
SET TimeZone = 'UTC';
SET extra_float_digits = 1;
SELECT format('%s|%s|%s', t.table_name, x.n, x.digest)
FROM information_schema.tables t
CROSS JOIN LATERAL (
  SELECT
    (xpath('/row/n/text()', query_to_xml(
      format('SELECT count(*) AS n FROM %I.%I', t.table_schema, t.table_name), false, true, '')))[1]::text AS n,
    (xpath('/row/d/text()', query_to_xml(
      format('SELECT coalesce(md5(string_agg(r::text, E''\n'' ORDER BY r::text COLLATE "C")), ''empty'') AS d FROM %I.%I r',
             t.table_schema, t.table_name), false, true, '')))[1]::text AS digest
) x
WHERE t.table_schema = 'public' AND t.table_type = 'BASE TABLE'
ORDER BY t.table_name;
