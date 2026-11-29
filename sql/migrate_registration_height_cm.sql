-- Height was always stored in centimeters; rename the mislabeled column.
ALTER TABLE registration
  CHANGE COLUMN height_kg height_cm DECIMAL(10,2) NULL;
