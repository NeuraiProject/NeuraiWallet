import Foundation

/// Represents a wallet with various properties including its type.
/// Conforms to `Codable` and `Identifiable` for encoding/decoding and unique identification.
struct Wallet: Codable, Identifiable, Equatable {
    let id: UUID
    let label: String
    let balance: String
    let chain: Chain
    let preferredBalanceUnit: XnaUnit
    let receiveAddress: String
    let transactions: [Transaction]
    let hideBalance: Bool
        
    /// Initializes a new Wallet instance.
    /// - Parameters:
    ///   - id: Unique identifier for the wallet. Defaults to a new UUID.
    ///   - label: Display label for the wallet.
    ///   - balance: Current balance of the wallet as a string.
    ///   - preferredBalanceUnit: The preferred unit for displaying balance (e.g., XNA).
    ///   - receiveAddress: The address to receive funds.
    ///   - transactions: An array of transactions associated with the wallet.
    ///   - hideBalance: Indicates whether the balance should be hidden.
    init(id: UUID = UUID(), label: String, balance: String, chain: Chain = .onchain, preferredBalanceUnit: XnaUnit = .sats, receiveAddress: String, transactions: [Transaction], hideBalance: Bool) {
        self.id = id
        self.label = label
        self.balance = balance
        self.chain = chain
        self.preferredBalanceUnit = preferredBalanceUnit
        self.receiveAddress = receiveAddress
        self.transactions = transactions
        self.hideBalance = hideBalance
    }
}

extension Wallet {
    static var mock: Wallet {
        Wallet(
            label: "Mock Wallet",
            balance: "123450000",
            preferredBalanceUnit: .sats,
            receiveAddress: "NX7syqGJzweY57vW2K1D9G3kn8DXSq9Azc",
            transactions: Transaction.mockTransactions, // Includes multiple transactions
            hideBalance: false
        )
    }
}

extension Wallet {
    var formattedBalance: String {
        guard let balanceDecimal = Decimal(string: balance) else { return balance }
        return balanceDecimal.formatted(as: preferredBalanceUnit)
    }
}
