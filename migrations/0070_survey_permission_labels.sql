-- Rename survey permissions without changing any grants.
UPDATE permission_definitions SET name='查看问卷调查' WHERE code='survey.read';
UPDATE permission_definitions SET name='管理问卷调查' WHERE code='survey.manage';
UPDATE permission_definitions SET name='查看问卷回答' WHERE code='survey.response.read';
UPDATE permission_definitions SET name='查看问卷统计' WHERE code='survey.analytics.read';
UPDATE permission_definitions SET name='导出问卷调查' WHERE code='survey.export';
