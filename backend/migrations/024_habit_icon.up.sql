ALTER TABLE habits ADD COLUMN icon text NOT NULL DEFAULT 'ToolHeart';
ALTER TABLE habits ADD CONSTRAINT habits_icon_chk CHECK (icon IN (
  'PlanFootprints','PlanDroplets','Moon','PlanSun','ToolHeart',
  'Sprout','Coffee','Sparkles','BookOpen','Footprints'
));
