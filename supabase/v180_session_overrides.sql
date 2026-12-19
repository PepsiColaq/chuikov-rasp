-- Замены и отмены для сессионных пар (id вида sl_…).
-- overrides.lesson_id смотрел на lessons(id), поэтому вставка замены на
-- сессионную пару падала с ошибкой внешнего ключа (409 / overrides_lesson_id_fkey).
-- Снимаем ограничение: id хранится как текст и может ссылаться на lessons или session_lessons.
alter table public.overrides drop constraint if exists overrides_lesson_id_fkey;

-- Проверка: должно вернуть 0 строк (ограничение снято).
select 'FK overrides_lesson_id_fkey снят' as status
where not exists (
  select 1 from pg_constraint where conname = 'overrides_lesson_id_fkey'
);
