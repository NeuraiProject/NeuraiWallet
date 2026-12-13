//
//  Utilities.swift
//  BlueWallet
//
//  Created by Marcos Rodriguez on 6/4/24.
//  Copyright © 2024 BlueWallet. All rights reserved.
//

import Foundation

var numberFormatter: NumberFormatter {
    let formatter = NumberFormatter()
    formatter.numberStyle = .decimal
    formatter.maximumFractionDigits = 0
    formatter.locale = Locale.current
    return formatter
}

extension Double {
    func formattedPriceString() -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .decimal
        formatter.maximumFractionDigits = 8
        return formatter.string(from: NSNumber(value: self)) ?? "--"
    }

    func formattedCurrencyString() -> String {
        let formatter = NumberFormatter()
        formatter.numberStyle = .currency
        formatter.maximumFractionDigits = 8
        formatter.currencySymbol = fiatUnit(currency: Currency.getUserPreferredCurrency())?.symbol
        return formatter.string(from: NSNumber(value: self)) ?? "--"
    }
}

extension Date {
    var formattedDate: String {
        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .short
        return formatter.string(from: self)
    }
}
