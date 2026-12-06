ALTER TABLE appointments ADD COLUMN series TEXT NOT NULL DEFAULT '';

INSERT INTO staff_release_markers VALUES('product-series-0059',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
