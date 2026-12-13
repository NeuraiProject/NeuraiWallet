//
//  XnaUnit.swift
//  BlueWallet
//
//  Created by Marcos Rodriguez on 4/14/24.
//  Copyright © 2024 BlueWallet. All rights reserved.
//
import Foundation

enum XnaUnit: String, Codable {
    case xna = "XNA"
    case sats = "sats"
    case localCurrency = "local_currency"

    init(rawString: String) {
        self = XnaUnit(rawValue: rawString) ?? .xna
    }
}
