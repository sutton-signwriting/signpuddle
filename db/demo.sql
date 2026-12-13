-- Synthetic examples for a disposable development database only.
INSERT INTO collections (id, legacy_sgn, name, description, kind, icon, language, country, region, public_level, published, archived_at)
VALUES
('00000000-0000-4000-8000-000000000001',42,'Jardim','Árvores & flores','dictionary','📘','Libras','BR','BR-SP',1,true,NULL),
('00000000-0000-4000-8000-000000000002',43,'Ocean stories','Waves and tides','literature','📚','ASL','US','US-CA',1,true,NULL),
('00000000-0000-4000-8000-000000000003',44,'Private garden','','dictionary','📘','Libras','BR',NULL,0,true,NULL),
('00000000-0000-4000-8000-000000000004',45,'Archived garden','','dictionary','📘','Libras','BR',NULL,1,true,now()),
('00000000-0000-4000-8000-000000000005',46,'Unpublished garden','','dictionary','📘','Libras','BR',NULL,1,false,NULL);

INSERT INTO entries (id, collection_id, legacy_sid, sign, signtext, text, source, detail, attribution)
VALUES ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001',1,
  'AS10011L520x520S10000490x490','L520x520S10000490x490 R520x520S10011490x490 S38700463x496',
  'A sample passage','Demonstration','Left and right lanes','Demo author');
INSERT INTO terms (entry_id,ordinal,term,language) VALUES
('10000000-0000-4000-8000-000000000001',2,'Flower','en'),
('10000000-0000-4000-8000-000000000001',1,'Flor','pt');

INSERT INTO legacy_catalogs(ui,locale,messages) VALUES (7,'pt-BR','{}') ON CONFLICT (ui) DO NOTHING;
