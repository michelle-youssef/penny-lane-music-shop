-- =============================================
-- Migration: Add password reset columns to Users
-- Run this ONCE on your Azure SQL database
-- =============================================

IF NOT EXISTS (
  SELECT 1 FROM sys.columns
  WHERE object_id = OBJECT_ID('Users') AND name = 'reset_token'
)
BEGIN
  ALTER TABLE Users ADD reset_token NVARCHAR(255) NULL;
  ALTER TABLE Users ADD reset_token_expiry DATETIME2 NULL;
  PRINT 'Added reset_token columns to Users table';
END
ELSE
BEGIN
  PRINT 'Reset token columns already exist — skipping';
END
GO
