-- Optional Silong Café menu seed for cloud MySQL setup.
-- Run after schema.sql. The live application currently reads menu.js.
CREATE DATABASE IF NOT EXISTS silong_cafe CHARACTER SET utf8mb4;
USE silong_cafe;

CREATE TABLE IF NOT EXISTS menu_categories (
  id VARCHAR(40) PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  note VARCHAR(200) NULL,
  sort_order INT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS menu_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  category_id VARCHAR(40) NOT NULL,
  name VARCHAR(100) NOT NULL,
  description VARCHAR(300) NULL,
  tag VARCHAR(20) NULL,
  sort_order INT NOT NULL,
  is_available TINYINT(1) NOT NULL DEFAULT 1,
  UNIQUE KEY uq_menu_category_name (category_id, name),
  CONSTRAINT fk_menu_category FOREIGN KEY (category_id) REFERENCES menu_categories(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS menu_variants (
  id INT AUTO_INCREMENT PRIMARY KEY,
  item_id INT NOT NULL,
  name VARCHAR(30) NOT NULL,
  price INT NOT NULL,
  is_available TINYINT(1) NOT NULL DEFAULT 1,
  UNIQUE KEY uq_variant (item_id, name),
  CONSTRAINT fk_variant_item FOREIGN KEY (item_id) REFERENCES menu_items(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS menu_addons (
  name VARCHAR(80) PRIMARY KEY,
  price INT NOT NULL,
  is_available TINYINT(1) NOT NULL DEFAULT 1
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO menu_categories (id,name,note,sort_order) VALUES
('espresso','Espresso',NULL,1),
('classic','Classic Coffee',NULL,2),
('signature','Signature Coffee',NULL,3),
('noncoffee','Non-Coffee',NULL,4),
('matcha','Matcha Series',NULL,5),
('frappe','Frappe Series','Available in coffee or milk base',6),
('yogurt','Yogurt Series','Iced only',7),
('kislap','Kislap Refresher','Iced only',8);

INSERT IGNORE INTO menu_addons (name,price) VALUES
('Extra espresso shot',50),('Oat milk',40),('Whipped cream',30);
