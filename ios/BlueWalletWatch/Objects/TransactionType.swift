//
//  TransactionType.swift
//  BlueWallet
//
//  Created by Marcos Rodriguez on 11/20/24.
//  Copyright © 2024 BlueWallet. All rights reserved.
//


// Models/TransactionType.swift

import Foundation

// Preserve the nested "type" key when reading cached watch transactions.
enum TransactionType: String, Codable {
    case pending, sent, received, unknown

    enum CodingKeys: String, CodingKey {
        case rawValue = "type"
    }

    // MARK: - Decodable Conformance
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let typeString = try container.decode(String.self, forKey: .rawValue)
        self = TransactionType.fromRawString(typeString)
    }

    // MARK: - Encodable Conformance
    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(rawValue, forKey: .rawValue)
    }

    static func fromRawString(_ value: String) -> TransactionType {
        TransactionType(rawValue: value.lowercased()) ?? .unknown
    }
}
