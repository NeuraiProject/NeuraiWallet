//
//  UserDefaultsGroup.swift
//  MarketWidgetExtension
//
//  Created by Marcos Rodriguez on 10/31/20.
//  Copyright © 2020 BlueWallet. All rights reserved.
//

import Foundation

class UserDefaultsGroup {
    static private let suite = UserDefaults(suiteName: UserDefaultsGroupKey.GroupName.rawValue)

    static func getAllWalletsBalance() -> Double {
        guard let allWalletsBalance = suite?.string(forKey: UserDefaultsGroupKey.AllWalletsBalance.rawValue) else {
            return 0
        }

        return Double(allWalletsBalance) ?? 0
    }

    // Int: EPOCH value, Bool: Latest transaction is unconfirmed
    static func getAllWalletsLatestTransactionTime() -> LatestTransaction {
        guard let allWalletsTransactionTime = suite?.string(forKey: UserDefaultsGroupKey.AllWalletsLatestTransactionTime.rawValue) else {
            return LatestTransaction(isUnconfirmed: false, epochValue: 0)
        }

        if allWalletsTransactionTime == UserDefaultsGroupKey.LatestTransactionIsUnconfirmed.rawValue {
            return LatestTransaction(isUnconfirmed: true, epochValue: 0)
        } else {
            return LatestTransaction(isUnconfirmed: false, epochValue: Int(allWalletsTransactionTime) ?? 0)
        }
    }
}
