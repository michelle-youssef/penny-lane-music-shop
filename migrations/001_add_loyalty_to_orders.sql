-- =============================================
-- Migration: Add loyalty points columns to Orders
-- Run this ONCE on your Azure SQL database
-- =============================================

-- Add loyalty tracking columns to Orders table
IF NOT EXISTS (
  SELECT 1 FROM sys.columns
  WHERE object_id = OBJECT_ID('Orders') AND name = 'points_earned'
)
BEGIN
  ALTER TABLE Orders ADD points_earned INT NOT NULL DEFAULT 0;
  ALTER TABLE Orders ADD points_redeemed INT NOT NULL DEFAULT 0;
  ALTER TABLE Orders ADD loyalty_discount DECIMAL(10,2) NOT NULL DEFAULT 0.00;
  PRINT 'Added loyalty columns to Orders table';
END
ELSE
BEGIN
  PRINT 'Loyalty columns already exist — skipping';
END
GO

-- Verify the Users table already has loyalty_points (it should)
IF NOT EXISTS (
  SELECT 1 FROM sys.columns
  WHERE object_id = OBJECT_ID('Users') AND name = 'loyalty_points'
)
BEGIN
  ALTER TABLE Users ADD loyalty_points INT NOT NULL DEFAULT 0;
  PRINT 'Added loyalty_points to Users table';
END
GO
