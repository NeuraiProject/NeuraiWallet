//
//  WalletData.swift
//  BlueWallet
//
//  Created by Marcos Rodriguez on 4/14/24.
//  Copyright © 2024 BlueWallet. All rights reserved.
//

import Foundation

struct WalletData {
  var balance: Double
  var latestTransactionTime: LatestTransaction = LatestTransaction(isUnconfirmed: false, epochValue: 0)
  var formattedBalanceXNA: String {
    let formatter = NumberFormatter()
    formatter.numberStyle = .decimal
    formatter.maximumFractionDigits = 8
    formatter.roundingMode = .down
    let value = NSNumber(value: balance / 100_000_000)
    if let valueString = formatter.string(from: value) {
      return "\(String(describing: valueString)) \(XnaUnit.xna.rawValue)"
    } else {
      return "0 \(XnaUnit.xna.rawValue)"
    }
  }
}
