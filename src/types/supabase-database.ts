/**
 * Generated from hosted Supabase project mpsbzyiewkfanjmisogt on 2026-12-20.
 * Schema: public. Regenerate after reviewed migrations and commit the result.
 * This snapshot is not a migration source and does not include app_private routines.
 * Do not treat generated Insert/Update shapes as authorization; PostgreSQL RLS
 * and reviewed RPC contracts remain authoritative.
 */

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "17.1"
  }
  public: {
    Tables: {
      activity_members: {
        Row: {
          activity_id: string
          added_at: string
          created_at: string
          permission_overrides: NonNullable<Json>
          role: string
          status: string
          updated_at: string
          user_id: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          activity_id: string
          added_at?: string
          created_at?: string
          permission_overrides?: NonNullable<Json>
          role?: string
          status?: string
          updated_at?: string
          user_id: string
          workspace_id: string
        }
        Update: {
          activity_id?: string
          added_at?: string
          created_at?: string
          permission_overrides?: NonNullable<Json>
          role?: string
          status?: string
          updated_at?: string
          user_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "activity_members_activity_fk"
            columns: ["activity_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "business_activities"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "activity_members_workspace_member_fk"
            columns: ["workspace_id", "user_id"]
            isOneToOne: false
            referencedRelation: "workspace_members"
            referencedColumns: ["workspace_id", "user_id"]
          },
        ]
      }
      business_activities: {
        Row: {
          created_at: string
          created_by: string | null
          description: string | null
          id: string
          name: string
          status: string
          updated_at: string
          workspace_id: string
          workspace_type: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          name: string
          status?: string
          updated_at?: string
          workspace_id: string
          workspace_type?: string
        }
        Update: {
          created_at?: string
          created_by?: string | null
          description?: string | null
          id?: string
          name?: string
          status?: string
          updated_at?: string
          workspace_id?: string
          workspace_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "business_activities_workspace_fk"
            columns: ["workspace_id", "workspace_type"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id", "type"]
          },
        ]
      }
      financial_accounts: {
        Row: {
          account_identifier: string | null
          account_type: string
          activity_id: string | null
          closed_at: string | null
          closed_by: string | null
          closure_reason: string | null
          created_at: string
          created_by: string
          currency: string
          description: string | null
          id: string
          limit_owner_user_id: string | null
          name: string
          provider_code: string | null
          status: string
          updated_at: string
          workspace_id: string
          workspace_type: string
        }
        ComputedFields: never
        Insert: {
          account_identifier?: string | null
          account_type: string
          activity_id?: string | null
          closed_at?: string | null
          closed_by?: string | null
          closure_reason?: string | null
          created_at?: string
          created_by: string
          currency?: string
          description?: string | null
          id?: string
          limit_owner_user_id?: string | null
          name: string
          provider_code?: string | null
          status?: string
          updated_at?: string
          workspace_id: string
          workspace_type: string
        }
        Update: {
          account_identifier?: string | null
          account_type?: string
          activity_id?: string | null
          closed_at?: string | null
          closed_by?: string | null
          closure_reason?: string | null
          created_at?: string
          created_by?: string
          currency?: string
          description?: string | null
          id?: string
          limit_owner_user_id?: string | null
          name?: string
          provider_code?: string | null
          status?: string
          updated_at?: string
          workspace_id?: string
          workspace_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "financial_accounts_activity_fk"
            columns: ["activity_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "business_activities"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "financial_accounts_workspace_fk"
            columns: ["workspace_id", "workspace_type"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id", "type"]
          },
        ]
      }
      financial_overdraft_settings: {
        Row: {
          activity_id: string | null
          allow_overdraft: boolean
          created_at: string
          id: string
          updated_at: string
          updated_by: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          activity_id?: string | null
          allow_overdraft?: boolean
          created_at?: string
          id?: string
          updated_at?: string
          updated_by: string
          workspace_id: string
        }
        Update: {
          activity_id?: string | null
          allow_overdraft?: boolean
          created_at?: string
          id?: string
          updated_at?: string
          updated_by?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "financial_overdraft_settings_activity_fk"
            columns: ["activity_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "business_activities"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "financial_overdraft_settings_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      interspace_transfers: {
        Row: {
          created_at: string
          destination_account_id: string
          destination_activity_id: string | null
          destination_amount: number
          destination_currency: string
          destination_reversal_transaction_id: string | null
          destination_transaction_id: string | null
          destination_workspace_id: string
          destination_workspace_type: string
          exchange_rate: number | null
          exchange_rate_at: string | null
          exchange_rate_provider: string | null
          exchange_rate_source: string | null
          expires_at: string
          fee_amount: number
          fee_currency: string
          id: string
          idempotency_key: string | null
          note: string | null
          reject_reason: string | null
          requested_by: string
          responded_at: string | null
          responded_by: string | null
          reversal_reason: string | null
          reversed_at: string | null
          reversed_by: string | null
          source_account_id: string
          source_activity_id: string | null
          source_amount: number
          source_currency: string
          source_reversal_transaction_id: string | null
          source_transaction_id: string | null
          source_workspace_id: string
          source_workspace_type: string
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          destination_account_id: string
          destination_activity_id?: string | null
          destination_amount: number
          destination_currency: string
          destination_reversal_transaction_id?: string | null
          destination_transaction_id?: string | null
          destination_workspace_id: string
          destination_workspace_type: string
          exchange_rate?: number | null
          exchange_rate_at?: string | null
          exchange_rate_provider?: string | null
          exchange_rate_source?: string | null
          expires_at?: string
          fee_amount?: number
          fee_currency: string
          id?: string
          idempotency_key?: string | null
          note?: string | null
          reject_reason?: string | null
          requested_by: string
          responded_at?: string | null
          responded_by?: string | null
          reversal_reason?: string | null
          reversed_at?: string | null
          reversed_by?: string | null
          source_account_id: string
          source_activity_id?: string | null
          source_amount: number
          source_currency: string
          source_reversal_transaction_id?: string | null
          source_transaction_id?: string | null
          source_workspace_id: string
          source_workspace_type: string
          status?: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          destination_account_id?: string
          destination_activity_id?: string | null
          destination_amount?: number
          destination_currency?: string
          destination_reversal_transaction_id?: string | null
          destination_transaction_id?: string | null
          destination_workspace_id?: string
          destination_workspace_type?: string
          exchange_rate?: number | null
          exchange_rate_at?: string | null
          exchange_rate_provider?: string | null
          exchange_rate_source?: string | null
          expires_at?: string
          fee_amount?: number
          fee_currency?: string
          id?: string
          idempotency_key?: string | null
          note?: string | null
          reject_reason?: string | null
          requested_by?: string
          responded_at?: string | null
          responded_by?: string | null
          reversal_reason?: string | null
          reversed_at?: string | null
          reversed_by?: string | null
          source_account_id?: string
          source_activity_id?: string | null
          source_amount?: number
          source_currency?: string
          source_reversal_transaction_id?: string | null
          source_transaction_id?: string | null
          source_workspace_id?: string
          source_workspace_type?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "interspace_transfers_destination_account_id_fkey"
            columns: ["destination_account_id"]
            isOneToOne: false
            referencedRelation: "account_available_balances"
            referencedColumns: ["financial_account_id"]
          },
          {
            foreignKeyName: "interspace_transfers_destination_account_id_fkey"
            columns: ["destination_account_id"]
            isOneToOne: false
            referencedRelation: "account_balances"
            referencedColumns: ["financial_account_id"]
          },
          {
            foreignKeyName: "interspace_transfers_destination_account_id_fkey"
            columns: ["destination_account_id"]
            isOneToOne: false
            referencedRelation: "financial_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "interspace_transfers_destination_activity_fk"
            columns: ["destination_activity_id", "destination_workspace_id"]
            isOneToOne: false
            referencedRelation: "business_activities"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "interspace_transfers_destination_reversal_transaction_id_fkey"
            columns: ["destination_reversal_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "interspace_transfers_destination_transaction_id_fkey"
            columns: ["destination_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "interspace_transfers_destination_workspace_fk"
            columns: ["destination_workspace_id", "destination_workspace_type"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id", "type"]
          },
          {
            foreignKeyName: "interspace_transfers_source_account_id_fkey"
            columns: ["source_account_id"]
            isOneToOne: false
            referencedRelation: "account_available_balances"
            referencedColumns: ["financial_account_id"]
          },
          {
            foreignKeyName: "interspace_transfers_source_account_id_fkey"
            columns: ["source_account_id"]
            isOneToOne: false
            referencedRelation: "account_balances"
            referencedColumns: ["financial_account_id"]
          },
          {
            foreignKeyName: "interspace_transfers_source_account_id_fkey"
            columns: ["source_account_id"]
            isOneToOne: false
            referencedRelation: "financial_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "interspace_transfers_source_activity_fk"
            columns: ["source_activity_id", "source_workspace_id"]
            isOneToOne: false
            referencedRelation: "business_activities"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "interspace_transfers_source_reversal_transaction_id_fkey"
            columns: ["source_reversal_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "interspace_transfers_source_transaction_id_fkey"
            columns: ["source_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "interspace_transfers_source_workspace_fk"
            columns: ["source_workspace_id", "source_workspace_type"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id", "type"]
          },
        ]
      }
      permission_audit_logs: {
        Row: {
          action: string
          activity_id: string | null
          actor_user_id: string
          created_at: string
          id: string
          new_overrides: NonNullable<Json>
          old_overrides: NonNullable<Json>
          target_user_id: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          action: string
          activity_id?: string | null
          actor_user_id: string
          created_at?: string
          id?: string
          new_overrides: NonNullable<Json>
          old_overrides: NonNullable<Json>
          target_user_id: string
          workspace_id: string
        }
        Update: {
          action?: string
          activity_id?: string | null
          actor_user_id?: string
          created_at?: string
          id?: string
          new_overrides?: NonNullable<Json>
          old_overrides?: NonNullable<Json>
          target_user_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "permission_audit_logs_activity_fk"
            columns: ["activity_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "business_activities"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "permission_audit_logs_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      transaction_entries: {
        Row: {
          amount: number
          created_at: string
          currency: string
          entry_role: string
          financial_account_id: string
          id: string
          reversal_of_entry_id: string | null
          transaction_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string
          currency: string
          entry_role: string
          financial_account_id: string
          id?: string
          reversal_of_entry_id?: string | null
          transaction_id: string
        }
        Update: {
          amount?: number
          created_at?: string
          currency?: string
          entry_role?: string
          financial_account_id?: string
          id?: string
          reversal_of_entry_id?: string | null
          transaction_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "transaction_entries_account_fk"
            columns: ["financial_account_id"]
            isOneToOne: false
            referencedRelation: "account_available_balances"
            referencedColumns: ["financial_account_id"]
          },
          {
            foreignKeyName: "transaction_entries_account_fk"
            columns: ["financial_account_id"]
            isOneToOne: false
            referencedRelation: "account_balances"
            referencedColumns: ["financial_account_id"]
          },
          {
            foreignKeyName: "transaction_entries_account_fk"
            columns: ["financial_account_id"]
            isOneToOne: false
            referencedRelation: "financial_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_entries_reversal_fk"
            columns: ["reversal_of_entry_id"]
            isOneToOne: false
            referencedRelation: "transaction_entries"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transaction_entries_transaction_fk"
            columns: ["transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
        ]
      }
      transactions: {
        Row: {
          activity_id: string | null
          adjustment_direction: string | null
          amount: number
          amount_received: number | null
          category_id: string | null
          correction_reason: string | null
          created_at: string
          created_by: string
          currency: string
          description: string | null
          destination_account_id: string | null
          destination_currency: string | null
          exchange_rate: number | null
          exchange_rate_at: string | null
          exchange_rate_provider: string | null
          exchange_rate_source: string | null
          fee_amount: number
          fee_currency: string | null
          financial_account_id: string | null
          id: string
          idempotency_key: string | null
          interspace_transfer_id: string | null
          reference: string | null
          related_transaction_id: string | null
          requires_second_approval: boolean
          reversal_of_transaction_id: string | null
          status: string
          subcategory_id: string | null
          transaction_date: string
          transaction_type: string
          transfer_mode: string | null
          transfer_status: string | null
          updated_at: string
          validated_at: string | null
          validated_by: string | null
          workspace_id: string
          workspace_type: string
        }
        ComputedFields: never
        Insert: {
          activity_id?: string | null
          adjustment_direction?: string | null
          amount: number
          amount_received?: number | null
          category_id?: string | null
          correction_reason?: string | null
          created_at?: string
          created_by: string
          currency: string
          description?: string | null
          destination_account_id?: string | null
          destination_currency?: string | null
          exchange_rate?: number | null
          exchange_rate_at?: string | null
          exchange_rate_provider?: string | null
          exchange_rate_source?: string | null
          fee_amount?: number
          fee_currency?: string | null
          financial_account_id?: string | null
          id?: string
          idempotency_key?: string | null
          interspace_transfer_id?: string | null
          reference?: string | null
          related_transaction_id?: string | null
          requires_second_approval?: boolean
          reversal_of_transaction_id?: string | null
          status?: string
          subcategory_id?: string | null
          transaction_date?: string
          transaction_type: string
          transfer_mode?: string | null
          transfer_status?: string | null
          updated_at?: string
          validated_at?: string | null
          validated_by?: string | null
          workspace_id: string
          workspace_type: string
        }
        Update: {
          activity_id?: string | null
          adjustment_direction?: string | null
          amount?: number
          amount_received?: number | null
          category_id?: string | null
          correction_reason?: string | null
          created_at?: string
          created_by?: string
          currency?: string
          description?: string | null
          destination_account_id?: string | null
          destination_currency?: string | null
          exchange_rate?: number | null
          exchange_rate_at?: string | null
          exchange_rate_provider?: string | null
          exchange_rate_source?: string | null
          fee_amount?: number
          fee_currency?: string | null
          financial_account_id?: string | null
          id?: string
          idempotency_key?: string | null
          interspace_transfer_id?: string | null
          reference?: string | null
          related_transaction_id?: string | null
          requires_second_approval?: boolean
          reversal_of_transaction_id?: string | null
          status?: string
          subcategory_id?: string | null
          transaction_date?: string
          transaction_type?: string
          transfer_mode?: string | null
          transfer_status?: string | null
          updated_at?: string
          validated_at?: string | null
          validated_by?: string | null
          workspace_id?: string
          workspace_type?: string
        }
        Relationships: [
          {
            foreignKeyName: "transactions_account_fk"
            columns: ["financial_account_id"]
            isOneToOne: false
            referencedRelation: "account_available_balances"
            referencedColumns: ["financial_account_id"]
          },
          {
            foreignKeyName: "transactions_account_fk"
            columns: ["financial_account_id"]
            isOneToOne: false
            referencedRelation: "account_balances"
            referencedColumns: ["financial_account_id"]
          },
          {
            foreignKeyName: "transactions_account_fk"
            columns: ["financial_account_id"]
            isOneToOne: false
            referencedRelation: "financial_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_activity_fk"
            columns: ["activity_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "business_activities"
            referencedColumns: ["id", "workspace_id"]
          },
          {
            foreignKeyName: "transactions_destination_account_fk"
            columns: ["destination_account_id"]
            isOneToOne: false
            referencedRelation: "account_available_balances"
            referencedColumns: ["financial_account_id"]
          },
          {
            foreignKeyName: "transactions_destination_account_fk"
            columns: ["destination_account_id"]
            isOneToOne: false
            referencedRelation: "account_balances"
            referencedColumns: ["financial_account_id"]
          },
          {
            foreignKeyName: "transactions_destination_account_fk"
            columns: ["destination_account_id"]
            isOneToOne: false
            referencedRelation: "financial_accounts"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_interspace_transfer_id_fkey"
            columns: ["interspace_transfer_id"]
            isOneToOne: false
            referencedRelation: "interspace_transfers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_related_fk"
            columns: ["related_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_reversal_fk"
            columns: ["reversal_of_transaction_id"]
            isOneToOne: false
            referencedRelation: "transactions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "transactions_workspace_fk"
            columns: ["workspace_id", "workspace_type"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id", "type"]
          },
        ]
      }
      user_profiles: {
        Row: {
          avatar_path: string | null
          created_at: string
          display_name: string | null
          id: string
          locale: string
          timezone: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          avatar_path?: string | null
          created_at?: string
          display_name?: string | null
          id: string
          locale?: string
          timezone?: string
          updated_at?: string
        }
        Update: {
          avatar_path?: string | null
          created_at?: string
          display_name?: string | null
          id?: string
          locale?: string
          timezone?: string
          updated_at?: string
        }
        Relationships: []
      }
      workspace_members: {
        Row: {
          created_at: string
          joined_at: string
          permission_overrides: NonNullable<Json>
          role: string
          status: string
          updated_at: string
          user_id: string
          workspace_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          joined_at?: string
          permission_overrides?: NonNullable<Json>
          role: string
          status?: string
          updated_at?: string
          user_id: string
          workspace_id: string
        }
        Update: {
          created_at?: string
          joined_at?: string
          permission_overrides?: NonNullable<Json>
          role?: string
          status?: string
          updated_at?: string
          user_id?: string
          workspace_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "workspace_members_workspace_id_fkey"
            columns: ["workspace_id"]
            isOneToOne: false
            referencedRelation: "workspaces"
            referencedColumns: ["id"]
          },
        ]
      }
      workspaces: {
        Row: {
          created_at: string
          id: string
          name: string
          owner_user_id: string
          status: string
          type: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          name: string
          owner_user_id: string
          status?: string
          type: string
          updated_at?: string
        }
        Update: {
          created_at?: string
          id?: string
          name?: string
          owner_user_id?: string
          status?: string
          type?: string
          updated_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      account_available_balances: {
        Row: {
          activity_id: string | null
          available_balance: number | null
          currency: string | null
          financial_account_id: string | null
          posted_balance: number | null
          reserved_outgoing: number | null
          workspace_id: string | null
        }
        ComputedFields: never
        Insert: {
          activity_id?: string | null
          available_balance?: never
          currency?: string | null
          financial_account_id?: string | null
          posted_balance?: never
          reserved_outgoing?: never
          workspace_id?: string | null
        }
        Update: {
          activity_id?: string | null
          available_balance?: never
          currency?: string | null
          financial_account_id?: string | null
          posted_balance?: never
          reserved_outgoing?: never
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "financial_accounts_activity_fk"
            columns: ["activity_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "business_activities"
            referencedColumns: ["id", "workspace_id"]
          },
        ]
      }
      account_balances: {
        Row: {
          activity_id: string | null
          balance: number | null
          currency: string | null
          financial_account_id: string | null
          workspace_id: string | null
        }
        ComputedFields: never
        Insert: {
          activity_id?: string | null
          balance?: never
          currency?: string | null
          financial_account_id?: string | null
          workspace_id?: string | null
        }
        Update: {
          activity_id?: string | null
          balance?: never
          currency?: string | null
          financial_account_id?: string | null
          workspace_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "financial_accounts_activity_fk"
            columns: ["activity_id", "workspace_id"]
            isOneToOne: false
            referencedRelation: "business_activities"
            referencedColumns: ["id", "workspace_id"]
          },
        ]
      }
    }
    Functions: {
      set_member_permission_overrides: {
        Args: {
          target_activity_id?: string
          target_overrides: Json
          target_user_id: string
          target_workspace_id: string
        }
        Returns: undefined
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
