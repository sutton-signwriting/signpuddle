-- Synthetic examples for a disposable development database only.
INSERT INTO collections (id, legacy_sgn, name, description, kind, icon, language, country, region, public_level, published, archived_at)
VALUES
('00000000-0000-4000-8000-000000000001',42,'Jardim','Árvores & flores','dictionary','📘','Libras','BR','BR-SP',1,true,NULL),
('00000000-0000-4000-8000-000000000002',43,'Ocean stories','Waves and tides','literature','📚','ASL','US','US-CA',1,true,NULL),
('00000000-0000-4000-8000-000000000003',44,'Private garden','','dictionary','📘','Libras','BR',NULL,0,true,NULL),
('00000000-0000-4000-8000-000000000004',45,'Archived garden','','dictionary','📘','Libras','BR',NULL,1,true,now()),
('00000000-0000-4000-8000-000000000005',46,'Unpublished garden','','dictionary','📘','Libras','BR',NULL,1,false,NULL);
